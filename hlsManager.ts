import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile, ChildProcess } from 'node:child_process';
import { getOrRefreshToken, handleGoogleDrive401 } from './authManager';

const HLS_CACHE_ROOT = path.resolve('.cache', 'hls');
const META_CACHE_DIR = path.resolve('.cache', 'metadata');

// Target HLS segment duration in seconds (short for snappy startup & smooth seeking)
export const HLS_SEGMENT_DURATION = 3;

// Server-side lookahead window: generate up to 6 minutes ahead so the client
// can maintain a rock-solid 5-minute buffer window at all times.
const LOOKAHEAD_SECONDS = 360;
const RESUME_THRESHOLD_SECONDS = 270;

// Session & disk cache governance
const MAX_ACTIVE_SESSIONS = 4;
const IDLE_KILL_MS = 10 * 60 * 1000; // Kill FFmpeg after 10 min without any heartbeat/request
const SESSION_RETENTION_MS = 2 * 60 * 60 * 1000; // Keep disk segments up to 2 hours for instant revisit
const MAX_CACHE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB LRU cap on .cache/hls
const FIRST_SEGMENT_TIMEOUT_MS = 30000;
const SEGMENT_WAIT_TIMEOUT_MS = 25000;

export interface HlsSession {
  id: string;
  fileId: string;
  audioIndex: number;
  startTime: number; // Requested seek offset in seconds (integer)
  dir: string;
  playlistPath: string;
  process: ChildProcess | null;
  throttleTimer: ReturnType<typeof setInterval> | null;
  token: string;
  isThrottled: boolean;
  isComplete: boolean;
  isKilled: boolean;
  hasRetriedAuth: boolean;
  error: string | null;
  stderrTail: string;
  segmentCount: number;
  cachedDuration: number; // Seconds generated in this session (relative to startTime)
  highestRequestedSeg: number;
  clientTime: number; // Last reported absolute playback time from player heartbeat
  lastHeartbeatAt: number;
  lastAccess: number;
  createdAt: number;
  totalBytes: number;
  hasVideoHevc: boolean;
  audioCodec: string | null;
  audioChannels: number | null;
}

const sessions = new Map<string, HlsSession>();

// Ensure cache directory exists and remove stale folders from previous process runs
try {
  if (fs.existsSync(HLS_CACHE_ROOT)) {
    for (const entry of fs.readdirSync(HLS_CACHE_ROOT)) {
      const fullPath = path.join(HLS_CACHE_ROOT, entry);
      try {
        fs.rmSync(fullPath, { recursive: true, force: true });
      } catch {}
    }
  } else {
    fs.mkdirSync(HLS_CACHE_ROOT, { recursive: true });
  }
} catch (err) {
  console.warn('[Nebula HLS] Failed to initialize HLS cache directory:', err);
}

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
}

function isSafeFilename(name: string): boolean {
  return /^(init\.mp4|seg_\d{5,}\.m4s)$/.test(name);
}

function parseDurationValue(val: any): number {
  if (!val) return 0;
  if (typeof val === 'number') return isFinite(val) && !isNaN(val) ? val : 0;
  if (typeof val !== 'string') return 0;
  const trimmed = val.trim();
  if (trimmed.includes(':')) {
    const parts = trimmed.split(':');
    if (parts.length === 3) {
      return (parseFloat(parts[0]) || 0) * 3600 + (parseFloat(parts[1]) || 0) * 60 + (parseFloat(parts[2]) || 0);
    }
    if (parts.length === 2) {
      return (parseFloat(parts[0]) || 0) * 60 + (parseFloat(parts[1]) || 0);
    }
  }
  const n = parseFloat(trimmed);
  return isNaN(n) ? 0 : n;
}

interface TrackMetadata {
  audioCodec: string | null;
  audioChannels: number | null;
  videoCodec: string | null;
  duration: number;
}

function readCachedMetadata(fileId: string, audioIndex: number): TrackMetadata {
  const safeFileId = sanitizeId(fileId);
  const metaFile = path.join(META_CACHE_DIR, `${safeFileId}.json`);
  if (!fs.existsSync(metaFile)) {
    return { audioCodec: null, audioChannels: null, videoCodec: null, duration: 0 };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    const track = Array.isArray(parsed.audioTracks) ? parsed.audioTracks[audioIndex] : null;
    return {
      audioCodec: track?.codec || null,
      audioChannels: typeof track?.channels === 'number' ? track.channels : null,
      videoCodec: parsed.videoCodec || null,
      duration: parseDurationValue(parsed.duration),
    };
  } catch {
    return { audioCodec: null, audioChannels: null, videoCodec: null, duration: 0 };
  }
}

async function probeCodecQuick(fileId: string, audioIndex: number, token: string): Promise<TrackMetadata> {
  const existing = readCachedMetadata(fileId, audioIndex);
  if (existing.audioCodec) return existing;

  return new Promise((resolve) => {
    const driveUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
    const headersParam = `Authorization: Bearer ${token}\r\n`;
    const args = [
      '-v', 'error',
      '-headers', headersParam,
      '-show_entries', 'format=duration:stream=index,codec_type,codec_name,channels',
      '-of', 'json',
      driveUrl,
    ];
    execFile('ffprobe', args, { timeout: 15000, maxBuffer: 5 * 1024 * 1024 }, (err, stdout) => {
      if (err || !stdout) {
        return resolve(existing);
      }
      try {
        const data = JSON.parse(stdout);
        const streams: any[] = data.streams || [];
        const videoStream = streams.find((s) => s.codec_type === 'video');
        const audioStreams = streams.filter((s) => s.codec_type === 'audio');
        const audioStream = audioStreams[audioIndex];
        resolve({
          audioCodec: audioStream?.codec_name || null,
          audioChannels: typeof audioStream?.channels === 'number' ? audioStream.channels : null,
          videoCodec: videoStream?.codec_name || null,
          duration: parseDurationValue(data.format?.duration) || existing.duration,
        });
      } catch {
        resolve(existing);
      }
    });
  });
}

function getAudioArgs(codec: string | null, channels: number | null): string[] {
  const normalized = (codec || '').toLowerCase();
  // Browser-native codecs inside fMP4 MSE: direct packet passthrough (0% CPU, original fidelity)
  if (['aac', 'mp3', 'flac', 'opus'].includes(normalized)) {
    return ['-c:a', 'copy'];
  }
  // Proprietary codecs (EAC3/AC3/DTS/TrueHD/Vorbis): transparent AAC transcode preserving surround
  let bitrate = '320k';
  if (channels !== null && channels > 0) {
    if (channels === 1) bitrate = '128k';
    else if (channels === 2) bitrate = '192k';
    else bitrate = '320k';
  }
  return ['-c:a', 'aac', '-b:a', bitrate];
}

function parseEventPlaylist(playlistPath: string): {
  raw: string;
  segmentCount: number;
  cachedDuration: number;
  hasEndList: boolean;
  hasInit: boolean;
} {
  if (!fs.existsSync(playlistPath)) {
    return { raw: '', segmentCount: 0, cachedDuration: 0, hasEndList: false, hasInit: false };
  }
  try {
    const raw = fs.readFileSync(playlistPath, 'utf8');
    let segmentCount = 0;
    let cachedDuration = 0;
    const extInfRegex = /#EXTINF:([0-9.]+)/g;
    let match: RegExpExecArray | null;
    while ((match = extInfRegex.exec(raw)) !== null) {
      segmentCount++;
      cachedDuration += parseFloat(match[1]) || 0;
    }
    return {
      raw,
      segmentCount,
      cachedDuration,
      hasEndList: raw.includes('#EXT-X-ENDLIST'),
      hasInit: raw.includes('init.mp4'),
    };
  } catch {
    return { raw: '', segmentCount: 0, cachedDuration: 0, hasEndList: false, hasInit: false };
  }
}

function rewritePlaylist(raw: string, sessionId: string): string {
  const encodedSession = encodeURIComponent(sessionId);
  return raw
    .replace(
      /URI="init\.mp4"/g,
      `URI="/api/hls/segment?session=${encodedSession}&file=init.mp4"`
    )
    .replace(
      /^(seg_\d{5,}\.m4s)\s*$/gm,
      `/api/hls/segment?session=${encodedSession}&file=$1`
    );
}

function updateSessionProgress(session: HlsSession) {
  const info = parseEventPlaylist(session.playlistPath);
  session.segmentCount = info.segmentCount;
  session.cachedDuration = info.cachedDuration;
  if (info.hasEndList) {
    session.isComplete = true;
  }
}

function signalProcess(session: HlsSession, signal: NodeJS.Signals) {
  if (!session.process || session.process.exitCode !== null || session.process.killed) {
    return;
  }
  if (process.platform === 'win32' && (signal === 'SIGSTOP' || signal === 'SIGCONT')) {
    return;
  }
  try {
    session.process.kill(signal);
  } catch {}
}

function evaluateThrottle(session: HlsSession) {
  if (!session.process || session.isComplete || session.isKilled || session.process.exitCode !== null) {
    return;
  }
  if (process.platform === 'win32') return;

  updateSessionProgress(session);

  // Determine client playhead position relative to this session's startTime.
  // Prefer player heartbeat (clientTime) when recent; fall back to highestRequestedSeg.
  const hasRecentHeartbeat = Date.now() - session.lastHeartbeatAt < 15000;
  const playheadRelative = hasRecentHeartbeat
    ? Math.max(0, session.clientTime - session.startTime)
    : session.highestRequestedSeg * HLS_SEGMENT_DURATION;

  const aheadSeconds = session.cachedDuration - playheadRelative;

  if (!session.isThrottled && aheadSeconds >= LOOKAHEAD_SECONDS) {
    session.isThrottled = true;
    signalProcess(session, 'SIGSTOP');
  } else if (session.isThrottled && aheadSeconds <= RESUME_THRESHOLD_SECONDS) {
    session.isThrottled = false;
    signalProcess(session, 'SIGCONT');
  }
}

function killSessionProcess(session: HlsSession) {
  if (session.throttleTimer) {
    clearInterval(session.throttleTimer);
    session.throttleTimer = null;
  }
  if (session.isKilled) return;
  session.isKilled = true;
  if (session.process && session.process.exitCode === null) {
    // Always wake a SIGSTOPped process before killing so it reaps cleanly
    if (session.isThrottled) {
      session.isThrottled = false;
      signalProcess(session, 'SIGCONT');
    }
    signalProcess(session, 'SIGKILL');
  }
  session.process = null;
}

function removeSessionDir(session: HlsSession) {
  try {
    if (fs.existsSync(session.dir)) {
      fs.rmSync(session.dir, { recursive: true, force: true });
    }
  } catch {}
}

function destroySession(session: HlsSession) {
  killSessionProcess(session);
  removeSessionDir(session);
  sessions.delete(session.id);
}

function computeDirSize(dirPath: string): number {
  let total = 0;
  try {
    if (!fs.existsSync(dirPath)) return 0;
    for (const file of fs.readdirSync(dirPath)) {
      try {
        const st = fs.statSync(path.join(dirPath, file));
        if (st.isFile()) total += st.size;
      } catch {}
    }
  } catch {}
  return total;
}

function enforceCacheLimits() {
  const now = Date.now();
  const list = Array.from(sessions.values()).sort((a, b) => a.lastAccess - b.lastAccess);

  // 1. Pause/kill idle FFmpeg workers and drop expired sessions
  for (const s of list) {
    const idleMs = now - s.lastAccess;
    if (idleMs > IDLE_KILL_MS && s.process && s.process.exitCode === null) {
      killSessionProcess(s);
    }
    if (idleMs > SESSION_RETENTION_MS) {
      destroySession(s);
    }
  }

  // 2. Enforce total disk cache size cap via LRU eviction
  const remaining = Array.from(sessions.values()).sort((a, b) => a.lastAccess - b.lastAccess);
  let totalBytes = 0;
  for (const s of remaining) {
    s.totalBytes = computeDirSize(s.dir);
    totalBytes += s.totalBytes;
  }

  for (const s of remaining) {
    if (totalBytes <= MAX_CACHE_BYTES) break;
    // Do not evict the single most recently accessed session
    if (remaining.length <= 1) break;
    if (now - s.lastAccess < 30000) continue;
    totalBytes -= s.totalBytes;
    destroySession(s);
  }
}

// Background maintenance reaper (runs every 60s)
const reaperTimer = setInterval(enforceCacheLimits, 60000);
if (typeof reaperTimer.unref === 'function') {
  reaperTimer.unref();
}

function cleanupAllSessions() {
  for (const session of Array.from(sessions.values())) {
    killSessionProcess(session);
  }
}

process.on('exit', cleanupAllSessions);
process.on('SIGINT', () => {
  cleanupAllSessions();
  process.exit(0);
});
process.on('SIGTERM', () => {
  cleanupAllSessions();
  process.exit(0);
});

function spawnFfmpegWorker(session: HlsSession, req?: any) {
  if (!fs.existsSync(session.dir)) {
    fs.mkdirSync(session.dir, { recursive: true });
  }

  const driveUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(session.fileId)}?alt=media`;
  const headersParam = `Authorization: Bearer ${session.token}\r\n`;
  const audioArgs = getAudioArgs(session.audioCodec, session.audioChannels);

  const videoTagArgs: string[] = [];
  if (session.hasVideoHevc) {
    // Improve HEVC playback compatibility across Chromium/Safari fMP4 MSE
    videoTagArgs.push('-tag:v', 'hvc1');
  }

  const ffmpegArgs = [
    '-loglevel', 'warning',
    '-reconnect', '1',
    '-reconnect_streamed', '1',
    '-reconnect_on_network_error', '1',
    '-reconnect_delay_max', '2',
    '-multiple_requests', '1',
    '-tcp_nodelay', '1',
    '-recv_buffer_size', '16777216',
    '-analyzeduration', '4000000',
    '-probesize', '10000000',
    '-noaccurate_seek',
    '-ss', session.startTime.toString(),
    '-headers', headersParam,
    '-i', driveUrl,
    '-map', '0:v:0',
    '-map', `0:a:${session.audioIndex}`,
    '-c:v', 'copy',
    ...videoTagArgs,
    ...audioArgs,
    '-avoid_negative_ts', 'make_zero',
    '-max_muxing_queue_size', '4096',
    '-f', 'hls',
    '-hls_time', HLS_SEGMENT_DURATION.toString(),
    '-hls_list_size', '0',
    '-hls_playlist_type', 'event',
    '-hls_segment_type', 'fmp4',
    '-hls_fmp4_init_filename', 'init.mp4',
    '-hls_flags', 'independent_segments+temp_file',
    '-hls_segment_filename', path.join(session.dir, 'seg_%05d.m4s'),
    session.playlistPath,
  ];

  session.isKilled = false;
  session.isThrottled = false;
  session.isComplete = false;
  session.error = null;
  session.stderrTail = '';

  const proc = spawn('ffmpeg', ffmpegArgs);
  session.process = proc;

  if (session.throttleTimer) {
    clearInterval(session.throttleTimer);
  }
  // Monitor generated segment duration every second so FFmpeg pauses accurately
  // at the 6-minute lookahead cap even when stderr is completely silent.
  session.throttleTimer = setInterval(() => {
    evaluateThrottle(session);
  }, 1000);
  if (typeof session.throttleTimer.unref === 'function') {
    session.throttleTimer.unref();
  }

  proc.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString();
    session.stderrTail = (session.stderrTail + text).slice(-2000);
    if (!text.includes('Discarding stream metadata') && !text.includes('clamping to max')) {
      const trimmed = text.trim();
      if (trimmed) {
        console.warn(`[Nebula HLS ${session.id}]`, trimmed);
      }
    }
    evaluateThrottle(session);
  });

  proc.on('error', (err) => {
    console.error(`[Nebula HLS ${session.id}] Spawn error:`, err);
    session.error = `FFmpeg error: ${err.message}`;
  });

  proc.on('close', async (code) => {
    if (session.throttleTimer) {
      clearInterval(session.throttleTimer);
      session.throttleTimer = null;
    }
    if (session.process === proc) {
      session.process = null;
    }
    updateSessionProgress(session);

    if (session.isKilled) {
      return;
    }

    // Detect HTTP 401 auth expiration before first segment and self-heal once
    const looksLike401 =
      /401|Unauthorized|Server returned 401/i.test(session.stderrTail);
    if (looksLike401 && session.segmentCount === 0 && !session.hasRetriedAuth && req) {
      session.hasRetriedAuth = true;
      try {
        const freshToken = await handleGoogleDrive401(req);
        if (freshToken && !session.isKilled) {
          session.token = freshToken;
          console.log(`[Nebula HLS ${session.id}] Refreshed Google token after 401, retrying worker`);
          spawnFfmpegWorker(session, req);
          return;
        }
      } catch {}
    }

    if (code === 0) {
      session.isComplete = true;
    } else if (session.segmentCount === 0 && !session.error) {
      session.error = session.stderrTail.trim() || `FFmpeg exited with code ${code}`;
    }
  });
}

function findReusableSession(fileId: string, audioIndex: number, startTime: number): HlsSession | null {
  let best: HlsSession | null = null;
  for (const s of sessions.values()) {
    if (s.fileId !== fileId || s.audioIndex !== audioIndex || s.isKilled || s.error) {
      continue;
    }
    updateSessionProgress(s);
    // Exact match on startTime (e.g., playlist refresh during playback)
    if (Math.abs(s.startTime - startTime) <= 2) {
      return s;
    }
    // Check if target startTime falls strictly inside this session's already-generated disk cache
    const cachedEnd = s.startTime + s.cachedDuration;
    if (startTime >= s.startTime && startTime < cachedEnd - 3) {
      if (!best || s.lastAccess > best.lastAccess) {
        best = s;
      }
    }
  }
  return best;
}

function supersedeOldSessions(fileId: string, audioIndex: number, keepSessionId: string) {
  for (const s of Array.from(sessions.values())) {
    if (s.fileId === fileId && s.audioIndex === audioIndex && s.id !== keepSessionId) {
      // Stop the old FFmpeg worker right away so Drive bandwidth isn't wasted,
      // then delete its folder.
      destroySession(s);
    }
  }

  // Keep total active sessions bounded
  const active = Array.from(sessions.values())
    .filter((s) => s.id !== keepSessionId)
    .sort((a, b) => a.lastAccess - b.lastAccess);

  while (active.length >= MAX_ACTIVE_SESSIONS) {
    const oldest = active.shift();
    if (oldest) destroySession(oldest);
  }
}

function waitForFirstSegment(session: HlsSession, timeoutMs: number, req: any): Promise<boolean> {
  return new Promise((resolve) => {
    const started = Date.now();
    let aborted = false;

    const onAbort = () => {
      aborted = true;
    };
    req.on('close', onAbort);

    const check = () => {
      if (aborted) {
        req.off?.('close', onAbort);
        resolve(false);
        return;
      }
      updateSessionProgress(session);
      const initFile = path.join(session.dir, 'init.mp4');
      if (session.segmentCount >= 1 && fs.existsSync(initFile)) {
        req.off?.('close', onAbort);
        resolve(true);
        return;
      }
      if (session.error || (session.isComplete && session.segmentCount === 0)) {
        req.off?.('close', onAbort);
        resolve(false);
        return;
      }
      if (Date.now() - started >= timeoutMs) {
        req.off?.('close', onAbort);
        resolve(false);
        return;
      }
      setTimeout(check, 120);
    };
    check();
  });
}

function waitForFile(filePath: string, session: HlsSession, timeoutMs: number, req: any): Promise<boolean> {
  return new Promise((resolve) => {
    const started = Date.now();
    let aborted = false;

    const onAbort = () => {
      aborted = true;
    };
    req.on('close', onAbort);

    const check = () => {
      if (aborted) {
        req.off?.('close', onAbort);
        resolve(false);
        return;
      }
      if (fs.existsSync(filePath)) {
        req.off?.('close', onAbort);
        resolve(true);
        return;
      }
      if (session.isComplete || session.isKilled || !session.process) {
        req.off?.('close', onAbort);
        resolve(fs.existsSync(filePath));
        return;
      }
      if (Date.now() - started >= timeoutMs) {
        req.off?.('close', onAbort);
        resolve(false);
        return;
      }
      setTimeout(check, 100);
    };
    check();
  });
}

function setCorsHeaders(res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, HEAD, OPTIONS');
  res.setHeader(
    'Access-Control-Expose-Headers',
    'X-Nebula-Session, X-Nebula-Start-Time, X-Nebula-Cached-End, X-Nebula-Throttled, X-Nebula-Complete'
  );
}

export async function handleHlsRoutes(req: any, res: any): Promise<boolean> {
  const rawUrl = req.url || '';
  if (!rawUrl.startsWith('/api/hls/')) return false;

  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return true;
  }

  const url = new URL(rawUrl, `http://${req.headers.host || 'localhost:3000'}`);
  const pathname = url.pathname;

  // -------------------------------------------------------------
  // 1. GET /api/hls/playlist.m3u8
  //    Creates/reuses an fMP4 HLS session & serves rewritten EVENT playlist
  // -------------------------------------------------------------
  if (pathname === '/api/hls/playlist.m3u8') {
    const fileId = url.searchParams.get('fileId') || '';
    const audioIndex = Math.max(0, parseInt(url.searchParams.get('audioIndex') || '0', 10) || 0);
    const startTime = Math.max(0, Math.floor(parseFloat(url.searchParams.get('startTime') || '0') || 0));
    const existingSessionId = url.searchParams.get('session') || '';
    const token = await getOrRefreshToken(req, url.searchParams.get('token'));

    if (!fileId || !token) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Missing required fileId or token' }));
      return true;
    }

    let session: HlsSession | null = null;

    // 1. Check explicit session ID first (fast refresh path during live playback)
    if (existingSessionId && sessions.has(existingSessionId)) {
      const candidate = sessions.get(existingSessionId)!;
      if (candidate.fileId === fileId && candidate.audioIndex === audioIndex && !candidate.isKilled) {
        session = candidate;
        session.token = token;
      }
    }

    // 2. Otherwise check if an existing session already covers this startTime
    if (!session) {
      session = findReusableSession(fileId, audioIndex, startTime);
      if (session) {
        session.token = token;
      }
    }

    // 3. Spawn a new HLS session if none matches
    if (!session) {
      const meta = await probeCodecQuick(fileId, audioIndex, token);
      const safeFile = sanitizeId(fileId);
      const runId = crypto.randomBytes(4).toString('hex');
      const sessionId = `${safeFile}_a${audioIndex}_s${startTime}_${runId}`;
      const dir = path.join(HLS_CACHE_ROOT, sessionId);

      session = {
        id: sessionId,
        fileId,
        audioIndex,
        startTime,
        dir,
        playlistPath: path.join(dir, 'stream.m3u8'),
        process: null,
        throttleTimer: null,
        token,
        isThrottled: false,
        isComplete: false,
        isKilled: false,
        hasRetriedAuth: false,
        error: null,
        stderrTail: '',
        segmentCount: 0,
        cachedDuration: 0,
        highestRequestedSeg: 0,
        clientTime: startTime,
        lastHeartbeatAt: Date.now(),
        lastAccess: Date.now(),
        createdAt: Date.now(),
        totalBytes: 0,
        hasVideoHevc: (meta.videoCodec || '').toLowerCase() === 'hevc',
        audioCodec: meta.audioCodec,
        audioChannels: meta.audioChannels,
      };

      supersedeOldSessions(fileId, audioIndex, sessionId);
      sessions.set(sessionId, session);
      spawnFfmpegWorker(session, req);
    }

    session.lastAccess = Date.now();
    evaluateThrottle(session);

    // Wait for init.mp4 + first segment before replying to hls.js
    const ready = await waitForFirstSegment(session, FIRST_SEGMENT_TIMEOUT_MS, req);
    if (!ready) {
      if (!res.headersSent) {
        res.statusCode = session.error ? 502 : 504;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            error: session.error || 'Timed out waiting for initial HLS segment from Google Drive',
          })
        );
      }
      return true;
    }

    const parsed = parseEventPlaylist(session.playlistPath);
    const rewritten = rewritePlaylist(parsed.raw, session.id);
    const cachedEnd = session.startTime + parsed.cachedDuration;

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('X-Nebula-Session', session.id);
    res.setHeader('X-Nebula-Start-Time', session.startTime.toString());
    res.setHeader('X-Nebula-Cached-End', cachedEnd.toFixed(2));
    res.setHeader('X-Nebula-Throttled', session.isThrottled ? '1' : '0');
    res.setHeader('X-Nebula-Complete', session.isComplete ? '1' : '0');
    res.end(rewritten);
    return true;
  }

  // -------------------------------------------------------------
  // 2. GET /api/hls/segment?session=...&file=init.mp4|seg_00000.m4s
  // -------------------------------------------------------------
  if (pathname === '/api/hls/segment') {
    const sessionId = url.searchParams.get('session') || '';
    const file = url.searchParams.get('file') || '';

    if (!/^[a-zA-Z0-9_-]+$/.test(sessionId) || !isSafeFilename(file)) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'text/plain');
      res.end('Invalid session or filename');
      return true;
    }

    const session = sessions.get(sessionId);
    if (!session) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain');
      res.end('HLS session not found or expired');
      return true;
    }

    session.lastAccess = Date.now();

    const segMatch = file.match(/^seg_(\d+)\.m4s$/);
    if (segMatch) {
      const segIdx = parseInt(segMatch[1], 10);
      if (segIdx > session.highestRequestedSeg) {
        session.highestRequestedSeg = segIdx;
      }
      evaluateThrottle(session);
    }

    const filePath = path.join(session.dir, file);
    if (!fs.existsSync(filePath)) {
      const ready = await waitForFile(filePath, session, SEGMENT_WAIT_TIMEOUT_MS, req);
      if (!ready || !fs.existsSync(filePath)) {
        if (!res.headersSent) {
          res.statusCode = session.isComplete ? 404 : 504;
          res.setHeader('Content-Type', 'text/plain');
          res.end('Segment unavailable');
        }
        return true;
      }
    }

    try {
      const stat = fs.statSync(filePath);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Content-Length', stat.size);
      res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
      res.setHeader('X-Nebula-Session', session.id);
      res.setHeader('X-Nebula-Cached-End', (session.startTime + session.cachedDuration).toFixed(2));

      if (req.method === 'HEAD') {
        res.end();
        return true;
      }

      const stream = fs.createReadStream(filePath);
      stream.on('error', () => {
        if (!res.writableEnded) res.end();
      });
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    } catch {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end('Failed to read segment');
      }
    }
    return true;
  }

  // -------------------------------------------------------------
  // 3. GET /api/hls/status?session=...&currentTime=...
  //    Heartbeat used by VideoPlayer for throttler + cached-ahead UI bar
  // -------------------------------------------------------------
  if (pathname === '/api/hls/status') {
    const sessionId = url.searchParams.get('session') || '';
    const currentTimeParam = url.searchParams.get('currentTime');
    const session = sessions.get(sessionId);

    if (!session) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Session not found' }));
      return true;
    }

    session.lastAccess = Date.now();
    if (currentTimeParam !== null && currentTimeParam !== '') {
      const ct = parseFloat(currentTimeParam);
      if (!isNaN(ct) && ct >= 0) {
        session.clientTime = ct;
        session.lastHeartbeatAt = Date.now();
      }
    }

    evaluateThrottle(session);

    const cachedEnd = session.startTime + session.cachedDuration;
    const bufferedAhead = Math.max(0, cachedEnd - session.clientTime);

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.end(
      JSON.stringify({
        sessionId: session.id,
        startTime: session.startTime,
        cachedEnd,
        cachedDuration: session.cachedDuration,
        bufferedAhead,
        segmentCount: session.segmentCount,
        isComplete: session.isComplete,
        isThrottled: session.isThrottled,
        error: session.error,
      })
    );
    return true;
  }

  // -------------------------------------------------------------
  // 4. POST / DELETE /api/hls/stop?session=...
  //    Cleanly terminates the worker when the player closes
  // -------------------------------------------------------------
  if (pathname === '/api/hls/stop') {
    const sessionId = url.searchParams.get('session') || '';
    const session = sessions.get(sessionId);
    if (session) {
      destroySession(session);
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ ok: true }));
    return true;
  }

  res.statusCode = 404;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ error: 'Unknown HLS endpoint' }));
  return true;
}
