import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile, ChildProcess } from 'node:child_process';
import { getOrRefreshToken, handleGoogleDrive401, extractEffectiveToken } from './authManager';

const HLS_CACHE_ROOT = path.resolve('.cache', 'hls');
const META_CACHE_DIR = path.resolve('.cache', 'metadata');

// Target HLS segment duration in seconds (short for snappy startup & smooth seeking)
export const HLS_SEGMENT_DURATION = 3;

// Rolling lookahead window configuration (NO SIGSTOP/SIGCONT on cloud HTTP sockets!):
// Each batch downloads cleanly up to 6 minutes ahead of the playhead and exits cleanly.
// Once remaining ahead buffer drops below 4 minutes, a fresh continuation batch starts
// seamlessly with a brand-new HTTPS connection to Google Drive and appends to the
// master EVENT playlist with #EXT-X-DISCONTINUITY.
const LOOKAHEAD_SECONDS = 360; // 6 minutes ahead on disk (supports full 5-min browser RAM buffer)
const RESUME_THRESHOLD_SECONDS = 240; // Trigger next 6-minute window at 4 minutes remaining

// Session & disk cache governance
const MAX_ACTIVE_SESSIONS = 4;
const IDLE_KILL_MS = 10 * 60 * 1000;
const SESSION_RETENTION_MS = 2 * 60 * 60 * 1000;
const MAX_CACHE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB LRU cap
const FIRST_SEGMENT_TIMEOUT_MS = 30000;
const SEGMENT_WAIT_TIMEOUT_MS = 25000;
const MAX_CONSECUTIVE_BATCH_FAILURES = 3;

interface ParsedSegment {
  duration: number;
  filename: string;
}

interface HlsBatch {
  index: number;
  dir: string;
  playlistPath: string;
  requestedStart: number; // Exact source timestamp requested for this batch
  segments: ParsedSegment[];
  duration: number;
  hasInit: boolean;
  process: ChildProcess | null;
  isFinished: boolean; // True when FFmpeg exited or was cleanly stopped at window cap
  stoppedForWindow: boolean; // True when stopped cleanly because lookahead window was filled
  isKilled: boolean;
  hasRetriedAuth: boolean;
  stderrTail: string;
  exitCode: number | null;
  startedAt: number;
}

export interface HlsSession {
  id: string;
  fileId: string;
  audioIndex: number;
  startTime: number; // True content anchor in seconds (first keyframe of batch 0)
  requestedStart: number; // The seek position the client originally asked for
  expectedDuration: number; // Total container duration from metadata (0 if unknown)
  dir: string;
  token: string;
  sessionKey: string; // Stable per-session key so OAuth token rotation never busts segment URLs or leaks tokens
  batches: HlsBatch[];
  nextBatchIndex: number;
  monitorTimer: ReturnType<typeof setInterval> | null;
  isComplete: boolean;
  isKilled: boolean;
  consecutiveFailures: number;
  nextRetryAt: number;
  error: string | null;
  segmentCount: number;
  cachedDuration: number; // Total finalized duration across all batches
  highestRequestedSeg: number;
  clientTime: number; // Last reported absolute playhead time from client heartbeat
  lastHeartbeatAt: number;
  lastAccess: number;
  createdAt: number;
  totalBytes: number;
  hasVideoHevc: boolean;
  audioCodec: string | null;
  audioChannels: number | null;
  isPausedAtWindowCap: boolean;
  lastReq: any;
}

const sessions = new Map<string, HlsSession>();

// Initialize cache root and clear orphaned folders from previous runs
try {
  if (fs.existsSync(HLS_CACHE_ROOT)) {
    for (const entry of fs.readdirSync(HLS_CACHE_ROOT)) {
      try {
        fs.rmSync(path.join(HLS_CACHE_ROOT, entry), { recursive: true, force: true });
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
  if (existing.audioCodec && existing.videoCodec && existing.duration > 0) return existing;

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
        const videoCodec = videoStream?.codec_name || existing.videoCodec;
        const duration = parseDurationValue(data.format?.duration) || existing.duration;

        // Backfill videoCodec into existing metadata cache so legacy entries only re-probe once
        if (videoCodec) {
          const safeFileId = sanitizeId(fileId);
          const metaFile = path.join(META_CACHE_DIR, `${safeFileId}.json`);
          if (fs.existsSync(metaFile)) {
            try {
              const disk = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
              if (!disk.videoCodec) {
                disk.videoCodec = videoCodec;
                if (!disk.duration && duration > 0) disk.duration = duration;
                fs.writeFileSync(metaFile, JSON.stringify(disk), 'utf8');
              }
            } catch {}
          }
        }

        resolve({
          audioCodec: audioStream?.codec_name || existing.audioCodec,
          audioChannels: typeof audioStream?.channels === 'number' ? audioStream.channels : existing.audioChannels,
          videoCodec,
          duration,
        });
      } catch {
        resolve(existing);
      }
    });
  });
}

function getAudioArgs(codec: string | null, channels: number | null): string[] {
  const normalized = (codec || '').toLowerCase();
  if (['aac', 'mp3', 'flac', 'opus'].includes(normalized)) {
    return ['-c:a', 'copy'];
  }
  let bitrate = '320k';
  if (channels !== null && channels > 0) {
    if (channels === 1) bitrate = '128k';
    else if (channels === 2) bitrate = '192k';
    else bitrate = '320k';
  }
  return ['-c:a', 'aac', '-b:a', bitrate];
}

// Determine the source timestamp of the first keyframe at-or-before `target`.
// With stream copy (-c:v copy) input seeking cannot start mid-GOP, so the real
// content anchor of a batch can be up to one GOP earlier than the requested
// seek position. Knowing the true anchor keeps the client timeline, subtitles
// and resume points accurate instead of drifting by up to one GOP per seek.
function probeKeyframeStart(fileId: string, token: string, target: number): Promise<number | null> {
  return new Promise((resolve) => {
    const driveUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
    const headersParam = `Authorization: Bearer ${token}\r\n`;
    const from = Math.max(0, target).toFixed(3);
    const args = [
      '-v', 'error',
      '-headers', headersParam,
      '-seekable', '1',
      '-multiple_requests', '1',
      '-rw_timeout', '15000000',
      '-read_intervals', `${from}%+4`,
      '-select_streams', 'v:0',
      '-show_entries', 'frame=pts_time,key_frame,flags',
      '-of', 'json',
      driveUrl,
    ];
    execFile('ffprobe', args, { timeout: 12000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err || !stdout) return resolve(null);
      try {
        const data = JSON.parse(stdout);
        const frames: any[] = Array.isArray(data.frames) ? data.frames : [];
        for (const frame of frames) {
          const isKey =
            frame.key_frame === 1 || (typeof frame.flags === 'string' && frame.flags.includes('K'));
          if (!isKey) continue;
          const pts = parseDurationValue(frame.pts_time);
          if (!isFinite(pts) || pts < 0) continue;
          // pts_time 0 for a far seek means the probe result is not trustworthy
          if (pts === 0 && parseFloat(from) > 0) continue;
          return resolve(pts);
        }
        resolve(null);
      } catch {
        resolve(null);
      }
    });
  });
}

function parseBatchPlaylist(batch: HlsBatch): { hasEndList: boolean } {
  if (!fs.existsSync(batch.playlistPath)) {
    return { hasEndList: false };
  }
  try {
    const raw = fs.readFileSync(batch.playlistPath, 'utf8');
    const segments: ParsedSegment[] = [];
    let duration = 0;
    const lines = raw.split(/\r?\n/);
    let pendingDur: number | null = null;

    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith('#EXTINF:')) {
        const val = parseFloat(trimmed.slice(8));
        pendingDur = isNaN(val) ? HLS_SEGMENT_DURATION : val;
      } else if (/^seg_\d{5,}\.m4s$/.test(trimmed)) {
        const segDur = pendingDur !== null ? pendingDur : HLS_SEGMENT_DURATION;
        // Only expose segments that are completely renamed onto disk (atomic via temp_file)
        if (fs.existsSync(path.join(batch.dir, trimmed))) {
          segments.push({ duration: segDur, filename: trimmed });
          duration += segDur;
        }
        pendingDur = null;
      }
    }

    batch.segments = segments;
    batch.duration = duration;
    batch.hasInit = raw.includes('init.mp4') && fs.existsSync(path.join(batch.dir, 'init.mp4'));
    return { hasEndList: raw.includes('#EXT-X-ENDLIST') };
  } catch {
    return { hasEndList: false };
  }
}

function refreshSessionProgress(session: HlsSession) {
  let totalSegs = 0;
  let totalDur = 0;
  for (const batch of session.batches) {
    if (!batch.isFinished || batch.segments.length === 0) {
      parseBatchPlaylist(batch);
    }
    totalSegs += batch.segments.length;
    totalDur += batch.duration;
  }
  session.segmentCount = totalSegs;
  session.cachedDuration = totalDur;
}

function isAuthorizedForSession(req: any, url: URL, session?: HlsSession): boolean {
  if (extractEffectiveToken(req, url.searchParams.get('token'))) {
    return true;
  }
  const key = url.searchParams.get('k');
  if (session && key && key.length === session.sessionKey.length) {
    try {
      return crypto.timingSafeEqual(Buffer.from(key), Buffer.from(session.sessionKey));
    } catch {
      return false;
    }
  }
  return false;
}

function buildMasterPlaylist(session: HlsSession): string {
  refreshSessionProgress(session);
  const encodedSession = encodeURIComponent(session.id);
  // Segment URIs use a stable per-session key instead of the raw Google OAuth token:
  // keeps browser HTTP cache intact across token refreshes and avoids leaking credentials.
  const keyParam = `&k=${encodeURIComponent(session.sessionKey)}`;

  let maxTargetDur = HLS_SEGMENT_DURATION;
  for (const batch of session.batches) {
    for (const seg of batch.segments) {
      if (seg.duration > maxTargetDur) maxTargetDur = seg.duration;
    }
  }

  const lines: string[] = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    `#EXT-X-TARGETDURATION:${Math.max(1, Math.ceil(maxTargetDur))}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:EVENT',
    '#EXT-X-INDEPENDENT-SEGMENTS',
  ];

  let emittedAnyBatch = false;
  for (const batch of session.batches) {
    if (!batch.hasInit || batch.segments.length === 0) continue;
    if (emittedAnyBatch) {
      lines.push('#EXT-X-DISCONTINUITY');
    }
    lines.push(
      `#EXT-X-MAP:URI="/api/hls/segment?session=${encodedSession}&batch=${batch.index}&file=init.mp4${keyParam}"`
    );
    for (const seg of batch.segments) {
      lines.push(`#EXTINF:${seg.duration.toFixed(6)},`);
      lines.push(
        `/api/hls/segment?session=${encodedSession}&batch=${batch.index}&file=${seg.filename}${keyParam}`
      );
    }
    emittedAnyBatch = true;
  }

  if (session.isComplete) {
    lines.push('#EXT-X-ENDLIST');
  }

  return lines.join('\n') + '\n';
}

function getActiveBatch(session: HlsSession): HlsBatch | null {
  for (let i = session.batches.length - 1; i >= 0; i--) {
    const b = session.batches[i];
    if (b.process && b.process.exitCode === null && !b.isFinished) {
      return b;
    }
  }
  return null;
}

function stopBatchProcess(batch: HlsBatch, forWindowCap: boolean) {
  batch.stoppedForWindow = forWindowCap;
  batch.isKilled = !forWindowCap;
  batch.isFinished = true;
  if (batch.process && batch.process.exitCode === null) {
    try {
      batch.process.kill('SIGKILL');
    } catch {}
  }
  batch.process = null;
}

function killSessionProcesses(session: HlsSession) {
  if (session.monitorTimer) {
    clearInterval(session.monitorTimer);
    session.monitorTimer = null;
  }
  session.isKilled = true;
  for (const batch of session.batches) {
    if (batch.process && batch.process.exitCode === null) {
      stopBatchProcess(batch, false);
    }
  }
}

function removeSessionDir(session: HlsSession) {
  try {
    if (fs.existsSync(session.dir)) {
      fs.rmSync(session.dir, { recursive: true, force: true });
    }
  } catch {}
}

function destroySession(session: HlsSession) {
  killSessionProcesses(session);
  removeSessionDir(session);
  sessions.delete(session.id);
}

function getPlayheadRelative(session: HlsSession): number {
  const hasRecentHeartbeat = Date.now() - session.lastHeartbeatAt < 20000;
  if (hasRecentHeartbeat) {
    return Math.max(0, session.clientTime - session.startTime);
  }
  return session.highestRequestedSeg * HLS_SEGMENT_DURATION;
}

function spawnBatch(session: HlsSession, requestedStart: number) {
  const batchIndex = session.nextBatchIndex++;
  const dir = path.join(session.dir, `b${batchIndex}`);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const batch: HlsBatch = {
    index: batchIndex,
    dir,
    playlistPath: path.join(dir, 'stream.m3u8'),
    requestedStart,
    segments: [],
    duration: 0,
    hasInit: false,
    process: null,
    isFinished: false,
    stoppedForWindow: false,
    isKilled: false,
    hasRetriedAuth: false,
    stderrTail: '',
    exitCode: null,
    startedAt: Date.now(),
  };

  session.batches.push(batch);
  session.isPausedAtWindowCap = false;
  session.error = null;

  const driveUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(session.fileId)}?alt=media`;
  const headersParam = `Authorization: Bearer ${session.token}\r\n`;
  const audioArgs = getAudioArgs(session.audioCodec, session.audioChannels);

  const videoTagArgs: string[] = [];
  if (session.hasVideoHevc) {
    videoTagArgs.push('-tag:v', 'hvc1');
  }

  // Slight +0.05s nudge on continuation batches so -noaccurate_seek snaps cleanly
  // to the next IDR keyframe instead of repeating the previous batch's final GOP.
  const effectiveSeek = batchIndex === 0 ? requestedStart : requestedStart + 0.05;

  const ffmpegArgs = [
    '-loglevel', 'warning',
    '-reconnect', '1',
    '-reconnect_streamed', '1',
    '-reconnect_on_network_error', '1',
    '-reconnect_delay_max', '2',
    '-rw_timeout', '15000000',
    '-multiple_requests', '1',
    '-tcp_nodelay', '1',
    '-recv_buffer_size', '16777216',
    '-analyzeduration', '4000000',
    '-probesize', '10000000',
    '-noaccurate_seek',
    '-ss', effectiveSeek.toFixed(3),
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
    '-hls_segment_filename', path.join(dir, 'seg_%05d.m4s'),
    batch.playlistPath,
  ];

  const proc = spawn('ffmpeg', ffmpegArgs);
  batch.process = proc;

  proc.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString();
    batch.stderrTail = (batch.stderrTail + text).slice(-2000);
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      // Suppress harmless MKV->fMP4 audio packet jitter and expected encoder notices
      if (
        trimmed.includes('Discarding stream metadata') ||
        trimmed.includes('clamping to max') ||
        /Packet duration:\s*-\d+\s*\/\s*dts:.*is out of range/i.test(trimmed)
      ) {
        continue;
      }
      console.warn(`[Nebula HLS ${session.id}/b${batchIndex}]`, trimmed);
    }
  });

  proc.on('error', (err) => {
    console.error(`[Nebula HLS ${session.id}/b${batchIndex}] Spawn error:`, err);
    if (session.segmentCount === 0) {
      session.error = `FFmpeg error: ${err.message}`;
    }
  });

  proc.on('close', async (code) => {
    batch.exitCode = code;
    batch.process = null;
    batch.isFinished = true;
    parseBatchPlaylist(batch);
    refreshSessionProgress(session);

    // If this batch was cleanly stopped at the 6-min window cap or by session kill, do nothing
    if (batch.stoppedForWindow || batch.isKilled || session.isKilled) {
      return;
    }

    // Handle HTTP 401 token expiry transparently once per batch (covers both startup and mid-movie refreshes)
    const looksLike401 = /401|Unauthorized|Server returned 401/i.test(batch.stderrTail);
    if (looksLike401 && batch.segments.length === 0 && !batch.hasRetriedAuth && session.lastReq) {
      batch.hasRetriedAuth = true;
      try {
        const freshToken = await handleGoogleDrive401(session.lastReq);
        if (freshToken && !session.isKilled) {
          session.token = freshToken;
          // Discard empty failed batch and retry cleanly
          session.batches = session.batches.filter((b) => b !== batch);
          try {
            fs.rmSync(batch.dir, { recursive: true, force: true });
          } catch {}
          console.log(`[Nebula HLS ${session.id}] Refreshed Google token after 401, retrying batch`);
          spawnBatch(session, requestedStart);
          return;
        }
      } catch {}
    }

    const absCachedEnd = session.startTime + session.cachedDuration;
    const reachedRealEnd =
      session.expectedDuration > 0
        ? absCachedEnd >= session.expectedDuration - 10
        : code === 0 && batch.segments.length > 0;

    if (reachedRealEnd) {
      session.isComplete = true;
      session.isPausedAtWindowCap = false;
      session.consecutiveFailures = 0;
      return;
    }

    // If a continuation batch produced zero segments, count failure & back off
    if (batch.segments.length === 0) {
      session.consecutiveFailures++;
      session.nextRetryAt = Date.now() + 2000 * session.consecutiveFailures;
      // Remove empty batch so playlist stays clean
      session.batches = session.batches.filter((b) => b !== batch);
      try {
        fs.rmSync(batch.dir, { recursive: true, force: true });
      } catch {}

      if (session.segmentCount === 0 || session.consecutiveFailures >= MAX_CONSECUTIVE_BATCH_FAILURES) {
        session.error = batch.stderrTail.trim() || `FFmpeg exited with code ${code}`;
      }
      return;
    }

    // Partial batch ended early (e.g. Google Drive reset connection mid-window).
    // Reset failure counter and allow evaluateWindow() to seamlessly spawn the next batch!
    session.consecutiveFailures = 0;
    session.nextRetryAt = Date.now() + 500;
    evaluateWindow(session);
  });
}

function evaluateWindow(session: HlsSession) {
  if (session.isComplete || session.isKilled) return;

  refreshSessionProgress(session);

  // Stop if we've reached the movie's true runtime
  if (session.expectedDuration > 0 && session.startTime + session.cachedDuration >= session.expectedDuration - 10) {
    const active = getActiveBatch(session);
    if (active) stopBatchProcess(active, true);
    session.isComplete = true;
    session.isPausedAtWindowCap = false;
    return;
  }

  const playheadRel = getPlayheadRelative(session);
  const aheadSeconds = session.cachedDuration - playheadRel;
  const active = getActiveBatch(session);

  // 1. If active batch has filled the 6-minute lookahead window, stop it CLEANLY
  //    (no SIGSTOP hanging TCP socket!). Next batch starts fresh when buffer drains below 4 min.
  if (active && aheadSeconds >= LOOKAHEAD_SECONDS) {
    parseBatchPlaylist(active);
    refreshSessionProgress(session);
    // Double-check after re-reading playlist so we only cut when we truly have >= LOOKAHEAD_SECONDS
    if (session.cachedDuration - playheadRel >= LOOKAHEAD_SECONDS) {
      stopBatchProcess(active, true);
      session.isPausedAtWindowCap = true;
    }
    return;
  }

  // 2. If no batch is currently running and ahead buffer has dropped below 4 minutes,
  //    automatically spawn the next 6-minute continuation batch!
  if (!active && aheadSeconds <= RESUME_THRESHOLD_SECONDS) {
    if (session.consecutiveFailures >= MAX_CONSECUTIVE_BATCH_FAILURES) return;
    if (Date.now() < session.nextRetryAt) return;
    if (Date.now() - session.lastAccess > IDLE_KILL_MS) return;

    const nextStart = session.startTime + session.cachedDuration;
    if (session.expectedDuration > 0 && nextStart >= session.expectedDuration - 3) {
      session.isComplete = true;
      return;
    }

    spawnBatch(session, nextStart);
  }
}

function startSessionMonitor(session: HlsSession) {
  if (session.monitorTimer) clearInterval(session.monitorTimer);
  session.monitorTimer = setInterval(() => {
    evaluateWindow(session);
  }, 1000);
  if (typeof session.monitorTimer.unref === 'function') {
    session.monitorTimer.unref();
  }
}

function computeDirSize(dirPath: string): number {
  let total = 0;
  try {
    if (!fs.existsSync(dirPath)) return 0;
    for (const entry of fs.readdirSync(dirPath)) {
      const full = path.join(dirPath, entry);
      try {
        const st = fs.statSync(full);
        if (st.isDirectory()) total += computeDirSize(full);
        else if (st.isFile()) total += st.size;
      } catch {}
    }
  } catch {}
  return total;
}

function enforceCacheLimits() {
  const now = Date.now();
  const list = Array.from(sessions.values()).sort((a, b) => a.lastAccess - b.lastAccess);

  for (const s of list) {
    const idleMs = now - s.lastAccess;
    if (idleMs > IDLE_KILL_MS) {
      for (const b of s.batches) {
        if (b.process && b.process.exitCode === null) {
          stopBatchProcess(b, false);
        }
      }
    }
    if (idleMs > SESSION_RETENTION_MS) {
      destroySession(s);
    }
  }

  const remaining = Array.from(sessions.values()).sort((a, b) => a.lastAccess - b.lastAccess);
  let totalBytes = 0;
  for (const s of remaining) {
    s.totalBytes = computeDirSize(s.dir);
    totalBytes += s.totalBytes;
  }

  for (const s of remaining) {
    if (totalBytes <= MAX_CACHE_BYTES) break;
    if (remaining.length <= 1) break;
    if (now - s.lastAccess < 30000) continue;
    totalBytes -= s.totalBytes;
    destroySession(s);
  }
}

const reaperTimer = setInterval(enforceCacheLimits, 60000);
if (typeof reaperTimer.unref === 'function') {
  reaperTimer.unref();
}

function cleanupAllSessions() {
  for (const session of Array.from(sessions.values())) {
    killSessionProcesses(session);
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

function findReusableSession(fileId: string, audioIndex: number, startTime: number): HlsSession | null {
  for (const s of sessions.values()) {
    if (s.fileId !== fileId || s.audioIndex !== audioIndex || s.isKilled) {
      continue;
    }
    refreshSessionProgress(s);
    if (Math.abs(s.requestedStart - startTime) <= 2 || Math.abs(s.startTime - startTime) <= 2) {
      return s;
    }
  }
  return null;
}

function supersedeOldSessions(fileId: string, audioIndex: number, keepSessionId: string) {
  for (const s of Array.from(sessions.values())) {
    if (s.fileId === fileId && s.audioIndex === audioIndex && s.id !== keepSessionId) {
      destroySession(s);
    }
  }

  const active = Array.from(sessions.values())
    .filter((s) => s.id !== keepSessionId)
    .sort((a, b) => a.lastAccess - b.lastAccess);

  while (active.length >= MAX_ACTIVE_SESSIONS) {
    const oldest = active.shift();
    if (oldest) destroySession(oldest);
  }
}

function waitForFirstSegment(session: HlsSession, timeoutMs: number, res: any): Promise<boolean> {
  return new Promise((resolve) => {
    const started = Date.now();
    let aborted = false;

    const onClose = () => {
      if (!res.writableEnded) {
        aborted = true;
      }
    };
    res.on('close', onClose);

    const check = () => {
      if (aborted) {
        res.off?.('close', onClose);
        resolve(false);
        return;
      }
      refreshSessionProgress(session);
      const firstBatch = session.batches[0];
      if (firstBatch && firstBatch.hasInit && firstBatch.segments.length >= 1) {
        res.off?.('close', onClose);
        resolve(true);
        return;
      }
      if (session.error || (session.isComplete && session.segmentCount === 0)) {
        res.off?.('close', onClose);
        resolve(false);
        return;
      }
      if (Date.now() - started >= timeoutMs) {
        res.off?.('close', onClose);
        resolve(false);
        return;
      }
      setTimeout(check, 120);
    };
    check();
  });
}

function waitForFile(filePath: string, batch: HlsBatch | undefined, session: HlsSession, timeoutMs: number, res: any): Promise<boolean> {
  return new Promise((resolve) => {
    const started = Date.now();
    let aborted = false;

    const onClose = () => {
      if (!res.writableEnded) {
        aborted = true;
      }
    };
    res.on('close', onClose);

    const check = () => {
      if (aborted) {
        res.off?.('close', onClose);
        resolve(false);
        return;
      }
      if (fs.existsSync(filePath)) {
        res.off?.('close', onClose);
        resolve(true);
        return;
      }
      if (session.isKilled || !batch || batch.isFinished || !batch.process) {
        res.off?.('close', onClose);
        resolve(fs.existsSync(filePath));
        return;
      }
      if (Date.now() - started >= timeoutMs) {
        res.off?.('close', onClose);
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
  //    Creates/reuses a rolling fMP4 HLS session & serves master EVENT playlist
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
    let keyStartProbe: Promise<number | null> | null = null;

    if (existingSessionId && sessions.has(existingSessionId)) {
      const candidate = sessions.get(existingSessionId)!;
      if (candidate.fileId === fileId && candidate.audioIndex === audioIndex && !candidate.isKilled) {
        session = candidate;
        session.token = token;
        session.lastReq = req;
      }
    }

    if (!session) {
      session = findReusableSession(fileId, audioIndex, startTime);
      if (session) {
        session.token = token;
        session.lastReq = req;
      }
    }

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
        requestedStart: startTime,
        expectedDuration: meta.duration,
        dir,
        token,
        sessionKey: crypto.randomBytes(12).toString('hex'),
        batches: [],
        nextBatchIndex: 0,
        monitorTimer: null,
        isComplete: false,
        isKilled: false,
        consecutiveFailures: 0,
        nextRetryAt: 0,
        error: null,
        segmentCount: 0,
        cachedDuration: 0,
        highestRequestedSeg: 0,
        clientTime: startTime,
        // 0 = no client heartbeat received yet (getPlayheadRelative then falls
        // back to highestRequestedSeg until the first heartbeat re-anchors it).
        lastHeartbeatAt: 0,
        lastAccess: Date.now(),
        createdAt: Date.now(),
        totalBytes: 0,
        hasVideoHevc: (meta.videoCodec || '').toLowerCase() === 'hevc',
        audioCodec: meta.audioCodec,
        audioChannels: meta.audioChannels,
        isPausedAtWindowCap: false,
        lastReq: req,
      };

      supersedeOldSessions(fileId, audioIndex, sessionId);
      sessions.set(sessionId, session);
      spawnBatch(session, startTime);
      startSessionMonitor(session);
      // Runs in parallel with the first segment download; applied below before
      // the playlist response goes out.
      keyStartProbe = probeKeyframeStart(fileId, token, startTime);
    }

    session.lastAccess = Date.now();
    evaluateWindow(session);

    const ready = await waitForFirstSegment(session, FIRST_SEGMENT_TIMEOUT_MS, res);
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

    // Align the session anchor with the true first keyframe while the client is
    // already waiting. Without this, the whole client-side timeline (progress
    // bar, subtitles, resume points) would drift by up to one GOP per seek.
    if (keyStartProbe) {
      let probeTimer: ReturnType<typeof setTimeout> | null = null;
      const keyStart = await Promise.race([
        keyStartProbe,
        new Promise<number | null>((resolve) => {
          probeTimer = setTimeout(() => resolve(null), 5000);
        }),
      ]);
      if (probeTimer) clearTimeout(probeTimer);
      if (
        keyStart !== null &&
        Number.isFinite(keyStart) &&
        keyStart >= 0 &&
        !session.isKilled &&
        Math.abs(keyStart - session.startTime) > 0.25
      ) {
        const roundedStart = Math.round(keyStart * 1000) / 1000;
        session.startTime = roundedStart;
        if (!session.lastHeartbeatAt) {
          session.clientTime = roundedStart;
        }
        console.log(
          `[Nebula HLS ${session.id}] Anchored to true keyframe start ${roundedStart.toFixed(3)}s (requested ${session.requestedStart}s)`
        );
      }
    }

    const playlist = buildMasterPlaylist(session);
    const cachedEnd = session.startTime + session.cachedDuration;

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('X-Nebula-Session', session.id);
    res.setHeader('X-Nebula-Start-Time', session.startTime.toString());
    res.setHeader('X-Nebula-Cached-End', cachedEnd.toFixed(2));
    res.setHeader('X-Nebula-Throttled', session.isPausedAtWindowCap ? '1' : '0');
    res.setHeader('X-Nebula-Complete', session.isComplete ? '1' : '0');
    res.end(playlist);
    return true;
  }

  // -------------------------------------------------------------
  // 2. GET /api/hls/segment?session=...&batch=0&file=init.mp4|seg_00000.m4s
  // -------------------------------------------------------------
  if (pathname === '/api/hls/segment') {
    const sessionId = url.searchParams.get('session') || '';
    const batchParam = url.searchParams.get('batch') || '0';
    const file = url.searchParams.get('file') || '';

    if (
      !/^[a-zA-Z0-9_-]+$/.test(sessionId) ||
      !/^\d+$/.test(batchParam) ||
      !isSafeFilename(file)
    ) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'text/plain');
      res.end('Invalid session, batch, or filename');
      return true;
    }

    const session = sessions.get(sessionId);
    if (!isAuthorizedForSession(req, url, session)) {
      res.statusCode = 401;
      res.setHeader('Content-Type', 'text/plain');
      res.end('Unauthorized');
      return true;
    }

    if (!session) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain');
      res.end('HLS session not found or expired');
      return true;
    }

    const batchIdx = parseInt(batchParam, 10);
    const batch = session.batches.find((b) => b.index === batchIdx);
    if (!batch) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain');
      res.end('HLS batch not found');
      return true;
    }

    session.lastAccess = Date.now();

    const segMatch = file.match(/^seg_(\d+)\.m4s$/);
    if (segMatch) {
      // Compute global segment index across batches for fallback playhead tracking
      let priorSegs = 0;
      for (const b of session.batches) {
        if (b.index >= batchIdx) break;
        priorSegs += b.segments.length;
      }
      const globalIdx = priorSegs + parseInt(segMatch[1], 10);
      if (globalIdx > session.highestRequestedSeg) {
        session.highestRequestedSeg = globalIdx;
      }
      evaluateWindow(session);
    }

    const filePath = path.join(batch.dir, file);
    if (!fs.existsSync(filePath)) {
      const ready = await waitForFile(filePath, batch, session, SEGMENT_WAIT_TIMEOUT_MS, res);
      if (!ready || !fs.existsSync(filePath)) {
        if (!res.headersSent) {
          res.statusCode = session.isComplete || batch.isFinished ? 404 : 504;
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
  //    Heartbeat: drives the rolling 6-min window and returns cache state
  // -------------------------------------------------------------
  if (pathname === '/api/hls/status') {
    const sessionId = url.searchParams.get('session') || '';
    const currentTimeParam = url.searchParams.get('currentTime');

    if (!extractEffectiveToken(req, url.searchParams.get('token'))) {
      res.statusCode = 401;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return true;
    }

    const session = sessions.get(sessionId);

    if (!session) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Session not found' }));
      return true;
    }

    session.lastAccess = Date.now();
    session.lastReq = req;
    if (currentTimeParam !== null && currentTimeParam !== '') {
      const ct = parseFloat(currentTimeParam);
      if (!isNaN(ct) && ct >= 0) {
        session.clientTime = ct;
        session.lastHeartbeatAt = Date.now();
      }
    }

    evaluateWindow(session);

    const cachedEnd = session.startTime + session.cachedDuration;
    const bufferedAhead = Math.max(0, cachedEnd - session.clientTime);
    const activeBatch = getActiveBatch(session);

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
        batchCount: session.batches.length,
        isExtending: Boolean(activeBatch),
        isComplete: session.isComplete,
        isThrottled: session.isPausedAtWindowCap,
        error: session.error,
      })
    );
    return true;
  }

  // -------------------------------------------------------------
  // 4. POST / DELETE /api/hls/stop?session=...
  // -------------------------------------------------------------
  if (pathname === '/api/hls/stop') {
    const sessionId = url.searchParams.get('session') || '';

    if (!extractEffectiveToken(req, url.searchParams.get('token'))) {
      res.statusCode = 401;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return true;
    }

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
