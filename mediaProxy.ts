import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { Readable } from 'node:stream';
import {
  handleAuthRoutes,
  getOAuthCredentials,
  hasClientSecret,
  getOrRefreshToken,
  handleGoogleDrive401,
} from './authManager';
import { handleHlsRoutes } from './hlsManager';

function getLocalNetworkIp(): string {
  try {
    const interfaces = os.networkInterfaces();
    const candidates: { name: string; address: string }[] = [];

    for (const [name, ifaceList] of Object.entries(interfaces)) {
      if (!ifaceList) continue;
      const isVirtual = /^(docker|vbox|br-|tun|tap|virbr|dummy|lo)/i.test(name);
      for (const iface of ifaceList) {
        if (iface.family === 'IPv4' && !iface.internal) {
          if (!isVirtual) {
            candidates.unshift({ name, address: iface.address });
          } else {
            candidates.push({ name, address: iface.address });
          }
        }
      }
    }

    const preferred = candidates.find((c) => /^(wl|wlan|en|eth|wi-fi|ethernet)/i.test(c.name));
    return preferred ? preferred.address : (candidates[0]?.address || '127.0.0.1');
  } catch {
    return '127.0.0.1';
  }
}

const trackMetadataCache = new Map<
  string,
  { audioTracks: any[]; subtitleTracks: any[]; duration: number; videoCodec?: string; timestamp: number }
>();

const metaCacheDir = path.resolve('.cache', 'metadata');
if (!fs.existsSync(metaCacheDir)) {
  try {
    fs.mkdirSync(metaCacheDir, { recursive: true });
  } catch {}
}

function parseDuration(val: any): number {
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

// File IDs come straight from query params and are used in filesystem paths —
// strip everything outside a safe charset so "../../" style traversal is impossible.
function safeCacheName(raw: string): string {
  return String(raw || '')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 120);
}

function isValidWebVtt(contents: Buffer): boolean {
  if (!contents || contents.length < 16) return false;
  const str = contents.toString('utf8', 0, Math.min(contents.length, 512));
  return str.startsWith('WEBVTT') && contents.includes(Buffer.from('-->'));
}

function getAudioTrackCodec(fileId: string, audioIndex: number): string | null {
  const cached = trackMetadataCache.get(fileId);
  if (cached?.audioTracks && cached.audioTracks[audioIndex]) {
    return cached.audioTracks[audioIndex].codec;
  }
  const metaCacheFile = path.join(metaCacheDir, `${safeCacheName(fileId)}.json`);
  if (fs.existsSync(metaCacheFile)) {
    try {
      const fileData = JSON.parse(fs.readFileSync(metaCacheFile, 'utf8'));
      if (fileData.audioTracks && fileData.audioTracks[audioIndex]) {
        return fileData.audioTracks[audioIndex].codec;
      }
    } catch {}
  }
  return null;
}

function sendJson(res: any, status: number, payload: any, cacheControl?: string) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (cacheControl) res.setHeader('Cache-Control', cacheControl);
  res.end(JSON.stringify(payload));
}

export async function handleApiRequest(req: any, res: any, next: any) {
  const rawUrl = req.url || '';

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, HEAD, OPTIONS');
    res.end();
    return;
  }

  // Auth routes
  if (rawUrl.startsWith('/api/auth/')) {
    const handled = await handleAuthRoutes(req, res);
    if (handled) return;
  }

  // Adaptive fMP4 HLS engine routes
  if (rawUrl.startsWith('/api/hls/')) {
    const handled = await handleHlsRoutes(req, res);
    if (handled) return;
  }

  // 0. /api/config & /api/network
  if (rawUrl.startsWith('/api/config') || rawUrl.startsWith('/api/network')) {
    const localIp = getLocalNetworkIp();
    const hostHeader = req.headers.host || '';
    const port = hostHeader.includes(':')
      ? parseInt(hostHeader.split(':')[1], 10)
      : process.env.PORT
      ? parseInt(process.env.PORT, 10)
      : 3000;
    const isCloud = Boolean(process.env.RENDER || process.env.VERCEL);
    const { clientId, apiKey } = getOAuthCredentials();

    sendJson(
      res,
      200,
      {
        GOOGLE_CLIENT_ID: clientId,
        GOOGLE_API_KEY: apiKey,
        hasClientSecret: hasClientSecret(),
        localIp,
        port,
        isCloud,
        networkUrl: `http://${localIp}:${port}`,
      },
      'no-cache'
    );
    return;
  }

  // 1. /api/tracks : Probe audio, subtitle, video codec, and duration via ffprobe
  if (rawUrl.startsWith('/api/tracks')) {
    try {
      const url = new URL(rawUrl, `http://${req.headers.host || 'localhost:3000'}`);
      const fileId = url.searchParams.get('fileId');
      const token = await getOrRefreshToken(req, url.searchParams.get('token'));

      if (!fileId || !token) {
        sendJson(res, 400, { error: 'Missing fileId or token' });
        return;
      }

      const cached = trackMetadataCache.get(fileId);
      if (cached && cached.videoCodec && Date.now() - cached.timestamp < 3600 * 24 * 1000) {
        sendJson(res, 200, {
          audioTracks: cached.audioTracks,
          subtitleTracks: cached.subtitleTracks,
          duration: cached.duration || 0,
          videoCodec: cached.videoCodec,
        });
        return;
      }

      const metaCacheFile = path.join(metaCacheDir, `${safeCacheName(fileId)}.json`);
      if (fs.existsSync(metaCacheFile)) {
        try {
          const diskContent = fs.readFileSync(metaCacheFile, 'utf-8');
          const parsed = JSON.parse(diskContent);
          if (parsed && parsed.videoCodec && (parsed.audioTracks || parsed.duration > 0)) {
            trackMetadataCache.set(fileId, {
              audioTracks: parsed.audioTracks || [],
              subtitleTracks: parsed.subtitleTracks || [],
              duration: parsed.duration || 0,
              videoCodec: parsed.videoCodec,
              timestamp: Date.now(),
            });
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.setHeader('Access-Control-Allow-Origin', '*');
            res.end(diskContent);
            return;
          }
        } catch (diskErr) {
          console.warn('[metadata cache read error]', diskErr);
        }
      }

      const driveUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
      const headersParam = `Authorization: Bearer ${token}\r\n`;

      execFile(
        'ffprobe',
        [
          '-headers', headersParam,
          '-seekable', '1',
          '-multiple_requests', '1',
          '-v', 'quiet',
          '-print_format', 'json',
          '-show_streams',
          '-show_format',
          driveUrl,
        ],
        { timeout: 25000, maxBuffer: 15 * 1024 * 1024 },
        (err, stdout) => {
          if (err || !stdout) {
            console.warn('[ffprobe] Could not probe streams:', err?.message);
            sendJson(res, 200, { audioTracks: [], subtitleTracks: [], duration: 0 });
            return;
          }
          try {
            const data = JSON.parse(stdout);
            const streams = data.streams || [];
            const format = data.format || {};

            let probedDuration = parseDuration(format.duration);
            if (probedDuration <= 0) {
              for (const s of streams) {
                const d =
                  parseDuration(s.duration) ||
                  parseDuration(s.tags?.DURATION) ||
                  parseDuration(s.tags?.duration) ||
                  parseDuration(s.tags?.['DURATION-eng']) ||
                  parseDuration(s.tags?.['DURATION-und']);
                if (d > probedDuration) probedDuration = d;
              }
            }
            if (probedDuration <= 0) {
              const formatTagDur =
                parseDuration(format.tags?.DURATION) || parseDuration(format.tags?.duration);
              if (formatTagDur > probedDuration) probedDuration = formatTagDur;
            }

            const videoStream = streams.find((s: any) => s.codec_type === 'video');
            const audioStreams = streams.filter((s: any) => s.codec_type === 'audio');
            const subtitleStreams = streams.filter((s: any) => s.codec_type === 'subtitle');

            const audioTracks = audioStreams.map((s: any, idx: number) => {
              const lang = s.tags?.language || s.tags?.LANGUAGE || 'und';
              const title = s.tags?.title || s.tags?.TITLE || `Track ${idx + 1}`;
              const channels = s.channels ? `${s.channels}ch` : '';
              const codec = (s.codec_name || '').toUpperCase();
              return {
                id: idx,
                streamIndex: s.index,
                codec: s.codec_name,
                channels: s.channels,
                language: lang,
                label: `${title} (${lang.toUpperCase()} • ${codec}${channels ? ' • ' + channels : ''})`,
              };
            });

            const subtitleTracks = subtitleStreams.map((s: any, idx: number) => {
              const lang = s.tags?.language || s.tags?.LANGUAGE || 'und';
              const title = s.tags?.title || s.tags?.TITLE || `Subtitle ${idx + 1}`;
              const codec = (s.codec_name || '').toUpperCase();
              const isBitmap = ['hdmv_pgs_subtitle', 'dvd_subtitle', 'dvb_subtitle'].includes(s.codec_name);
              return {
                id: idx,
                streamIndex: s.index,
                codec: s.codec_name,
                language: lang,
                isBitmap,
                label: `${title} (${lang.toUpperCase()} • ${codec}${isBitmap ? ' [PGS Bitmap]' : ''})`,
              };
            });

            const metaPayload = {
              audioTracks,
              subtitleTracks,
              duration: probedDuration,
              videoCodec: videoStream?.codec_name || undefined,
            };

            trackMetadataCache.set(fileId, { ...metaPayload, timestamp: Date.now() });
            fs.writeFile(metaCacheFile, JSON.stringify(metaPayload), () => {});

            sendJson(res, 200, metaPayload);
          } catch (parseErr: any) {
            console.error('[ffprobe parse error]:', parseErr);
            sendJson(res, 200, { audioTracks: [], subtitleTracks: [], duration: 0 });
          }
        }
      );
    } catch (err: any) {
      sendJson(res, 500, { error: err.message });
    }
    return;
  }

  // 2. /api/subtitles : Extract embedded subtitle track to WebVTT with disk caching
  if (rawUrl.startsWith('/api/subtitles')) {
    try {
      const url = new URL(rawUrl, `http://${req.headers.host || 'localhost:3000'}`);
      const fileId = url.searchParams.get('fileId');
      const streamIndex = url.searchParams.get('streamIndex');
      const isBitmap = url.searchParams.get('isBitmap') === 'true';
      const token = await getOrRefreshToken(req, url.searchParams.get('token'));
      const streamIdx = parseInt(streamIndex || '', 10);

      if (!fileId || !token || streamIndex === null || isNaN(streamIdx) || streamIdx < 0) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'text/plain');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.end('Missing fileId, streamIndex, or token');
        return;
      }

      if (isBitmap) {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.end('WEBVTT\n\n00:00:01.000 --> 00:00:10.000\n[PGS/Bitmap Subtitle: Please choose a text subtitle track or upload .srt]\n\n');
        return;
      }

      const cacheDir = path.resolve('.cache', 'subtitles');
      if (!fs.existsSync(cacheDir)) {
        try {
          fs.mkdirSync(cacheDir, { recursive: true });
        } catch {}
      }
      const cacheFile = path.join(cacheDir, `${safeCacheName(fileId)}_${streamIdx}.vtt`);

      if (fs.existsSync(cacheFile) && fs.statSync(cacheFile).size > 30) {
        try {
          const cached = fs.readFileSync(cacheFile);
          if (isValidWebVtt(cached)) {
            res.statusCode = 200;
            res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
            res.setHeader('Access-Control-Allow-Origin', '*');
            res.setHeader('Cache-Control', 'public, max-age=86400');
            res.setHeader('Content-Length', cached.length.toString());
            res.end(cached);
            return;
          }
          fs.unlinkSync(cacheFile);
        } catch {}
      }

      const driveUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
      const headersParam = `Authorization: Bearer ${token}\r\n`;

      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Transfer-Encoding', 'chunked');

      const ffmpeg = spawn('ffmpeg', [
        '-loglevel', 'error',
        '-reconnect', '1',
        '-reconnect_streamed', '1',
        '-reconnect_on_network_error', '1',
        '-reconnect_delay_max', '2',
        '-headers', headersParam,
        '-i', driveUrl,
        '-map', `0:${streamIdx}`,
        '-vn',
        '-an',
        '-c:s', 'webvtt',
        '-f', 'webvtt',
        'pipe:1',
      ]);
      const chunks: Buffer[] = [];

      ffmpeg.stdout.on('data', (c) => {
        chunks.push(c);
        if (!res.writableEnded) {
          res.write(c);
          if (typeof (res as any).flush === 'function') {
            (res as any).flush();
          }
        }
      });

      ffmpeg.stderr.on('data', (d) => {
        console.warn('[ffmpeg-sub]', d.toString().trim());
      });

      ffmpeg.on('close', (code) => {
        const fullData = Buffer.concat(chunks);
        if (code === 0 && isValidWebVtt(fullData)) {
          const tempFile = `${cacheFile}.tmp.${Date.now()}`;
          try {
            fs.writeFileSync(tempFile, fullData);
            fs.renameSync(tempFile, cacheFile);
          } catch (e) {
            console.warn('[subtitle cache write error]', e);
          }
        }
        if (!res.writableEnded) {
          res.end();
        }
      });

      ffmpeg.on('error', (err) => {
        console.error('[ffmpeg subtitle extraction error]', err);
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end('WEBVTT\n\n');
        } else if (!res.writableEnded) {
          res.end();
        }
      });

      const stopSubtitleExtraction = () => {
        if (!res.writableEnded) {
          try {
            ffmpeg.kill('SIGKILL');
          } catch {}
        }
      };
      res.on('close', stopSubtitleExtraction);
    } catch {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'text/vtt');
        res.end('WEBVTT\n\n');
      } else if (!res.writableEnded) {
        res.end();
      }
    }
    return;
  }

  // 2b. /api/thumbnail : High-resolution thumbnail proxy & FFmpeg frame grabber
  if (rawUrl.startsWith('/api/thumbnail')) {
    try {
      const url = new URL(rawUrl, `http://${req.headers.host || 'localhost:3000'}`);
      const fileId = url.searchParams.get('fileId');
      const googleThumbnailUrl = url.searchParams.get('url');
      const token = await getOrRefreshToken(req, url.searchParams.get('token'));

      if (!fileId) {
        res.statusCode = 400;
        res.end('Missing fileId');
        return;
      }

      const cacheDir = path.resolve('.cache', 'thumbnails');
      if (!fs.existsSync(cacheDir)) {
        fs.mkdirSync(cacheDir, { recursive: true });
      }
      const cacheFile = path.join(cacheDir, `${safeCacheName(fileId)}.jpg`);

      if (fs.existsSync(cacheFile) && fs.statSync(cacheFile).size > 500) {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.setHeader('Access-Control-Allow-Origin', '*');
        fs.createReadStream(cacheFile).pipe(res);
        return;
      }

      // Only proxy thumbnails from Google hosts — this endpoint attaches the
      // owner's Bearer token, so an arbitrary URL would leak credentials.
      let isTrustedThumbUrl = false;
      if (googleThumbnailUrl && googleThumbnailUrl.startsWith('https://')) {
        try {
          const thumbHost = new URL(googleThumbnailUrl).hostname.toLowerCase();
          isTrustedThumbUrl = /(^|\.)(googleapis\.com|googleusercontent\.com|gstatic\.com|google\.com)$/.test(thumbHost);
        } catch {}
      }
      if (googleThumbnailUrl && isTrustedThumbUrl) {
        try {
          const thumbHeaders: Record<string, string> = {};
          if (token) thumbHeaders['Authorization'] = `Bearer ${token}`;
          const gRes = await fetch(googleThumbnailUrl, { headers: thumbHeaders });
          if (gRes.ok) {
            const buffer = Buffer.from(await gRes.arrayBuffer());
            if (buffer.length > 500) {
              fs.writeFileSync(cacheFile, buffer);
              res.statusCode = 200;
              res.setHeader('Content-Type', gRes.headers.get('content-type') || 'image/jpeg');
              res.setHeader('Cache-Control', 'public, max-age=86400');
              res.setHeader('Access-Control-Allow-Origin', '*');
              res.end(buffer);
              return;
            }
          }
        } catch {}
      }

      if (!token) {
        res.statusCode = 401;
        res.end('Missing token for thumbnail generation');
        return;
      }

      const driveUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
      const headersParam = `Authorization: Bearer ${token}\r\n`;

      const captureFrame = (seekAt: string, onFail: () => void) => {
        const ffmpeg = spawn('ffmpeg', [
          '-ss', seekAt,
          '-headers', headersParam,
          '-i', driveUrl,
          '-vframes', '1',
          '-vf', 'scale=640:-1',
          '-q:v', '3',
          '-f', 'image2',
          '-c:v', 'mjpeg',
          'pipe:1',
        ]);
        const chunks: Buffer[] = [];
        ffmpeg.stdout.on('data', (c) => chunks.push(c));
        ffmpeg.on('close', (code) => {
          if (code === 0 && chunks.length > 0) {
            const img = Buffer.concat(chunks);
            fs.writeFile(cacheFile, img, () => {});
            if (!res.headersSent) {
              res.statusCode = 200;
              res.setHeader('Content-Type', 'image/jpeg');
              res.setHeader('Cache-Control', 'public, max-age=86400');
              res.setHeader('Access-Control-Allow-Origin', '*');
              res.end(img);
            }
          } else {
            onFail();
          }
        });
        const stopThumbnail = () => {
          if (!res.writableEnded) ffmpeg.kill('SIGKILL');
        };
        res.on('close', stopThumbnail);
      };

      captureFrame('00:00:10', () => {
        captureFrame('00:00:01', () => {
          if (!res.headersSent) {
            res.statusCode = 404;
            res.end('Thumbnail unavailable');
          }
        });
      });
    } catch (err: any) {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end(err.message);
      }
    }
    return;
  }

  // 3. /api/stream : Direct HTTP Range stream (VLC/MPV & non-MSE fallback)
  if (!rawUrl.startsWith('/api/stream')) {
    return next();
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return next();
  }

  try {
    const url = new URL(rawUrl, `http://${req.headers.host || 'localhost:3000'}`);
    const fileId = url.searchParams.get('fileId');
    const audioIndexStr = url.searchParams.get('audioIndex');
    const startTimeStr = url.searchParams.get('startTime');
    let token = await getOrRefreshToken(req, url.searchParams.get('token'));

    if (!fileId || !token) {
      sendJson(res, 400, { error: 'Missing required fileId or token' });
      return;
    }

    const driveUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;

    if (audioIndexStr !== null && audioIndexStr !== '') {
      const audioIndex = parseInt(audioIndexStr, 10) || 0;
      const startTime = startTimeStr ? Math.max(0, parseFloat(startTimeStr)) : 0;
      const directAudioParam = url.searchParams.get('directAudio');
      const headersParam = `Authorization: Bearer ${token}\r\n`;

      res.statusCode = 200;
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
      res.setHeader('Cache-Control', 'public, max-age=86400, no-transform');
      res.setHeader('Transfer-Encoding', 'chunked');
      res.setHeader('Content-Type', 'video/mp4');

      if (req.method === 'HEAD') {
        res.end();
        return;
      }

      let isPlayable = false;
      if (directAudioParam === '1' || directAudioParam === 'true') {
        isPlayable = true;
      } else if (directAudioParam === '0' || directAudioParam === 'false') {
        isPlayable = false;
      } else {
        const codec = getAudioTrackCodec(fileId, audioIndex);
        if (codec && ['aac', 'opus', 'flac', 'mp3', 'vorbis', 'wav'].includes(codec.toLowerCase())) {
          isPlayable = true;
        }
      }

      const audioArgs = isPlayable ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '320k'];
      const ffmpeg = spawn('ffmpeg', [
        '-loglevel', 'error',
        '-reconnect', '1',
        '-reconnect_streamed', '1',
        '-reconnect_on_network_error', '1',
        '-reconnect_delay_max', '2',
        '-multiple_requests', '1',
        '-tcp_nodelay', '1',
        '-recv_buffer_size', '16777216',
        '-noaccurate_seek',
        '-ss', startTime.toString(),
        '-headers', headersParam,
        '-i', driveUrl,
        '-map', '0:v:0',
        '-map', `0:a:${audioIndex}`,
        '-c:v', 'copy',
        ...audioArgs,
        '-avoid_negative_ts', 'make_zero',
        '-f', 'mp4',
        '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
        '-frag_duration', '1000000',
        '-max_muxing_queue_size', '4096',
        '-flush_packets', '1',
        'pipe:1',
      ]);
      ffmpeg.stdout.pipe(res);

      ffmpeg.stderr.on('data', (d) => {
        const s = d.toString();
        if (!s.includes('frame=') && !s.includes('speed=')) {
          console.warn('[ffmpeg-stream]', s.trim());
        }
      });

      let killed = false;
      const stopRemux = () => {
        if (!killed) {
          killed = true;
          try {
            ffmpeg.stdout.destroy();
            ffmpeg.kill('SIGKILL');
          } catch {}
        }
      };
      req.on('aborted', stopRemux);
      res.on('close', stopRemux);
      res.on('finish', stopRemux);

      ffmpeg.on('error', (err) => {
        console.error('[ffmpeg remux stream error]', err);
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end(`Transmux error: ${err.message}`);
        }
      });
      return;
    }

    const rangeHeader = req.headers.range;
    const requestHeaders: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (rangeHeader) requestHeaders['Range'] = rangeHeader;

    let driveRes = await fetch(driveUrl, { method: req.method, headers: requestHeaders });
    if (driveRes.status === 401) {
      const freshToken = await handleGoogleDrive401(req);
      if (freshToken) {
        token = freshToken;
        requestHeaders['Authorization'] = `Bearer ${token}`;
        driveRes = await fetch(driveUrl, { method: req.method, headers: requestHeaders });
        res.setHeader('Set-Cookie', `gdrive_token=${encodeURIComponent(token)}; Max-Age=2592000; Path=/; SameSite=Lax`);
      }
    }

    if (!driveRes.ok && driveRes.status !== 206) {
      const errorText = await driveRes.text();
      console.error(`[Drive Stream Proxy Error] Status: ${driveRes.status}`, errorText);
      res.statusCode = driveRes.status;
      res.setHeader('Content-Type', 'text/plain');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.end(`Google Drive Error (${driveRes.status}): ${errorText}`);
      return;
    }

    res.statusCode = driveRes.status;
    let contentType = driveRes.headers.get('content-type') || url.searchParams.get('mimeType') || 'video/mp4';
    if (contentType === 'application/octet-stream') {
      contentType = url.searchParams.get('mimeType') || 'video/mp4';
    }

    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, no-transform, max-age=3600');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');

    const contentRange = driveRes.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);
    const contentLength = driveRes.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    if (driveRes.body) {
      // @ts-ignore
      const nodeStream = Readable.fromWeb(driveRes.body);
      const stopDirectStream = () => {
        if (!res.writableEnded) nodeStream.destroy();
      };
      req.on('aborted', stopDirectStream);
      res.on('close', stopDirectStream);
      nodeStream.pipe(res);
    } else {
      res.end();
    }
  } catch (err: any) {
    console.error('[Drive Stream Proxy Exception]', err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'text/plain');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.end(`Stream Proxy Error: ${err.message}`);
    }
  }
}
