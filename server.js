// server.ts
import http from "node:http";
import fs4 from "node:fs";
import path4 from "node:path";
import { fileURLToPath } from "node:url";

// mediaProxy.ts
import fs3 from "node:fs";
import path3 from "node:path";
import os from "node:os";
import { spawn as spawn2, execFile as execFile2 } from "node:child_process";
import { Readable } from "node:stream";

// authManager.ts
import fs from "node:fs";
import path from "node:path";
function loadEnvFile(filePath) {
  if (fs.existsSync(filePath)) {
    try {
      const content = fs.readFileSync(filePath, "utf8");
      for (const line of content.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const eqIdx = trimmed.indexOf("=");
        if (eqIdx !== -1) {
          const key = trimmed.slice(0, eqIdx).trim();
          let val = trimmed.slice(eqIdx + 1).trim();
          if (val.startsWith('"') && val.endsWith('"') || val.startsWith("'") && val.endsWith("'")) {
            val = val.slice(1, -1);
          }
          if (!process.env[key]) {
            process.env[key] = val;
          }
        }
      }
    } catch {
    }
  }
}
loadEnvFile(path.resolve(".env"));
loadEnvFile(path.resolve(".env.local"));
var authCacheDir = path.resolve(".cache", "auth");
var authCacheFile = path.join(authCacheDir, "session.json");
var activeSession = null;
try {
  if (!fs.existsSync(authCacheDir)) {
    fs.mkdirSync(authCacheDir, { recursive: true });
  } else if (fs.existsSync(authCacheFile)) {
    const raw = fs.readFileSync(authCacheFile, "utf8");
    activeSession = JSON.parse(raw);
  }
} catch {
  activeSession = null;
}
function saveSession(session) {
  activeSession = session;
  try {
    if (!fs.existsSync(authCacheDir)) {
      fs.mkdirSync(authCacheDir, { recursive: true });
    }
    if (session) {
      fs.writeFileSync(authCacheFile, JSON.stringify(session, null, 2), "utf8");
    } else if (fs.existsSync(authCacheFile)) {
      fs.unlinkSync(authCacheFile);
    }
  } catch (e) {
    console.warn("[Nebula Auth] Failed to save session to disk cache:", e);
  }
}
function getOAuthCredentials() {
  const clientId = process.env.GOOGLE_CLIENT_ID || process.env.VITE_GOOGLE_CLIENT_ID || "";
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET || process.env.VITE_GOOGLE_CLIENT_SECRET || "";
  const apiKey = process.env.GOOGLE_API_KEY || process.env.VITE_GOOGLE_API_KEY || "";
  return { clientId, clientSecret, apiKey };
}
function hasClientSecret() {
  const { clientSecret } = getOAuthCredentials();
  return Boolean(clientSecret && clientSecret.trim().length > 0);
}
function clearAuthSession() {
  saveSession(null);
}
async function exchangeAuthCode(code) {
  const { clientId, clientSecret } = getOAuthCredentials();
  if (!clientId || !clientSecret) {
    throw new Error("Server is missing GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET");
  }
  const params = new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: "postmessage",
    grant_type: "authorization_code"
  });
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params.toString()
  });
  const data = await res.json();
  if (!res.ok || data.error) {
    const errorMsg = data.error_description || data.error || "Failed to exchange authorization code";
    throw new Error(errorMsg);
  }
  const expiresIn = parseInt(data.expires_in, 10) || 3600;
  const refreshToken = data.refresh_token || activeSession?.refresh_token;
  const session = {
    access_token: data.access_token,
    refresh_token: refreshToken,
    expires_at: Date.now() + (expiresIn - 60) * 1e3,
    token_type: data.token_type || "Bearer",
    scope: data.scope,
    updated_at: Date.now()
  };
  saveSession(session);
  return {
    ...data,
    refresh_token: refreshToken
  };
}
async function refreshAccessToken(refreshTokenArg) {
  const { clientId, clientSecret } = getOAuthCredentials();
  if (!clientId || !clientSecret) {
    throw new Error("Server is missing GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET");
  }
  const refreshToken = refreshTokenArg || activeSession?.refresh_token;
  if (!refreshToken) {
    throw new Error("No refresh token available to refresh session");
  }
  const params = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: "refresh_token"
  });
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params.toString()
  });
  const data = await res.json();
  if (!res.ok || data.error) {
    const errorMsg = data.error_description || data.error || "Failed to refresh token";
    throw new Error(errorMsg);
  }
  const expiresIn = parseInt(data.expires_in, 10) || 3600;
  const newRefreshToken = data.refresh_token || refreshToken;
  const session = {
    access_token: data.access_token,
    refresh_token: newRefreshToken,
    expires_at: Date.now() + (expiresIn - 60) * 1e3,
    token_type: data.token_type || "Bearer",
    scope: data.scope || activeSession?.scope,
    updated_at: Date.now()
  };
  saveSession(session);
  return {
    ...data,
    refresh_token: newRefreshToken
  };
}
function extractEffectiveToken(req, queryToken) {
  let token = queryToken?.trim();
  if (!token && req.headers?.authorization) {
    token = req.headers.authorization.replace(/^Bearer\s+/i, "").trim();
  }
  if (!token && req.headers?.cookie) {
    const match = req.headers.cookie.match(/gdrive_token=([^;]+)/);
    if (match) token = decodeURIComponent(match[1].trim());
  }
  if (!token && activeSession?.access_token) {
    token = activeSession.access_token;
  }
  if (activeSession?.access_token && token && token !== activeSession.access_token && activeSession.expires_at > Date.now()) {
    token = activeSession.access_token;
  }
  return token || "";
}
async function getOrRefreshToken(req, queryToken) {
  let token = extractEffectiveToken(req, queryToken);
  if (activeSession && activeSession.expires_at <= Date.now() + 6e4 && activeSession.refresh_token && hasClientSecret()) {
    try {
      const refreshed = await refreshAccessToken();
      if (refreshed?.access_token) {
        token = refreshed.access_token;
      }
    } catch (e) {
      console.warn("[Nebula Auth] Proactive token refresh notice:", e);
    }
  }
  return token;
}
async function handleGoogleDrive401(req) {
  if (!hasClientSecret()) return null;
  try {
    let reqRefreshToken;
    if (req?.headers?.cookie) {
      const match = req.headers.cookie.match(/gdrive_refresh_token=([^;]+)/);
      if (match) reqRefreshToken = decodeURIComponent(match[1].trim());
    }
    const result = await refreshAccessToken(reqRefreshToken);
    return result?.access_token || null;
  } catch (err) {
    console.error("[Nebula Auth] Automatic 401 token recovery failed:", err);
    return null;
  }
}
async function readJsonBody(req) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1e6) {
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}
async function handleAuthRoutes(req, res) {
  const rawUrl = req.url || "";
  const url = new URL(rawUrl, `http://${req.headers?.host || "localhost:3000"}`);
  const pathname = url.pathname;
  if (pathname === "/api/auth/token" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const code = body?.code;
      if (!code) {
        res.statusCode = 400;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: "Missing authorization code" }));
        return true;
      }
      const result = await exchangeAuthCode(code);
      const cookies = [
        `gdrive_token=${encodeURIComponent(result.access_token)}; Max-Age=2592000; Path=/; SameSite=Lax`
      ];
      if (result.refresh_token) {
        cookies.push(
          `gdrive_refresh_token=${encodeURIComponent(result.refresh_token)}; Max-Age=31536000; Path=/; SameSite=Lax`
        );
      }
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Set-Cookie", cookies);
      res.end(JSON.stringify(result));
    } catch (err) {
      console.error("[Nebula Auth] Token exchange error:", err);
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: err.message || "Token exchange failed" }));
    }
    return true;
  }
  if (pathname === "/api/auth/refresh" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      let refreshToken = body?.refresh_token;
      if (!refreshToken && req.headers?.cookie) {
        const match = req.headers.cookie.match(/gdrive_refresh_token=([^;]+)/);
        if (match) refreshToken = decodeURIComponent(match[1].trim());
      }
      if (!refreshToken && activeSession?.refresh_token) {
        refreshToken = activeSession.refresh_token;
      }
      if (!refreshToken) {
        res.statusCode = 401;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: "no_refresh_token", message: "No refresh token available. Please sign in." }));
        return true;
      }
      const result = await refreshAccessToken(refreshToken);
      const cookies = [
        `gdrive_token=${encodeURIComponent(result.access_token)}; Max-Age=2592000; Path=/; SameSite=Lax`
      ];
      if (result.refresh_token) {
        cookies.push(
          `gdrive_refresh_token=${encodeURIComponent(result.refresh_token)}; Max-Age=31536000; Path=/; SameSite=Lax`
        );
      }
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Set-Cookie", cookies);
      res.end(JSON.stringify(result));
    } catch (err) {
      console.warn("[Nebula Auth] Token refresh notice:", err?.message || err);
      res.statusCode = 401;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: err.message || "Token refresh failed" }));
    }
    return true;
  }
  if (pathname === "/api/auth/logout" && req.method === "POST") {
    clearAuthSession();
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Set-Cookie", [
      "gdrive_token=; Max-Age=0; Path=/; SameSite=Lax",
      "gdrive_refresh_token=; Max-Age=0; Path=/; SameSite=Lax"
    ]);
    res.end(JSON.stringify({ success: true }));
    return true;
  }
  if (pathname === "/api/auth/session" && req.method === "GET") {
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        hasSession: Boolean(activeSession?.access_token),
        hasRefreshToken: Boolean(activeSession?.refresh_token),
        expiresAt: activeSession?.expires_at || 0
      })
    );
    return true;
  }
  return false;
}

// hlsManager.ts
import fs2 from "node:fs";
import path2 from "node:path";
import crypto from "node:crypto";
import { spawn, execFile } from "node:child_process";
var HLS_CACHE_ROOT = path2.resolve(".cache", "hls");
var META_CACHE_DIR = path2.resolve(".cache", "metadata");
var HLS_SEGMENT_DURATION = 3;
var LOOKAHEAD_SECONDS = 360;
var RESUME_THRESHOLD_SECONDS = 240;
var MAX_ACTIVE_SESSIONS = 4;
var IDLE_KILL_MS = 10 * 60 * 1e3;
var SESSION_RETENTION_MS = 2 * 60 * 60 * 1e3;
var MAX_CACHE_BYTES = 2 * 1024 * 1024 * 1024;
var FIRST_SEGMENT_TIMEOUT_MS = 3e4;
var SEGMENT_WAIT_TIMEOUT_MS = 25e3;
var MAX_CONSECUTIVE_BATCH_FAILURES = 3;
var sessions = /* @__PURE__ */ new Map();
try {
  if (fs2.existsSync(HLS_CACHE_ROOT)) {
    for (const entry of fs2.readdirSync(HLS_CACHE_ROOT)) {
      try {
        fs2.rmSync(path2.join(HLS_CACHE_ROOT, entry), { recursive: true, force: true });
      } catch {
      }
    }
  } else {
    fs2.mkdirSync(HLS_CACHE_ROOT, { recursive: true });
  }
} catch (err) {
  console.warn("[Nebula HLS] Failed to initialize HLS cache directory:", err);
}
function sanitizeId(raw) {
  return raw.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
}
function isSafeFilename(name) {
  return /^(init\.mp4|seg_\d{5,}\.m4s)$/.test(name);
}
function parseDurationValue(val) {
  if (!val) return 0;
  if (typeof val === "number") return isFinite(val) && !isNaN(val) ? val : 0;
  if (typeof val !== "string") return 0;
  const trimmed = val.trim();
  if (trimmed.includes(":")) {
    const parts = trimmed.split(":");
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
function readCachedMetadata(fileId, audioIndex) {
  const safeFileId = sanitizeId(fileId);
  const metaFile = path2.join(META_CACHE_DIR, `${safeFileId}.json`);
  if (!fs2.existsSync(metaFile)) {
    return { audioCodec: null, audioChannels: null, videoCodec: null, duration: 0 };
  }
  try {
    const parsed = JSON.parse(fs2.readFileSync(metaFile, "utf8"));
    const track = Array.isArray(parsed.audioTracks) ? parsed.audioTracks[audioIndex] : null;
    return {
      audioCodec: track?.codec || null,
      audioChannels: typeof track?.channels === "number" ? track.channels : null,
      videoCodec: parsed.videoCodec || null,
      duration: parseDurationValue(parsed.duration)
    };
  } catch {
    return { audioCodec: null, audioChannels: null, videoCodec: null, duration: 0 };
  }
}
async function probeCodecQuick(fileId, audioIndex, token) {
  const existing = readCachedMetadata(fileId, audioIndex);
  if (existing.audioCodec && existing.videoCodec && existing.duration > 0) return existing;
  return new Promise((resolve) => {
    const driveUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
    const headersParam = `Authorization: Bearer ${token}\r
`;
    const args = [
      "-v",
      "error",
      "-headers",
      headersParam,
      "-show_entries",
      "format=duration:stream=index,codec_type,codec_name,channels",
      "-of",
      "json",
      driveUrl
    ];
    execFile("ffprobe", args, { timeout: 15e3, maxBuffer: 5 * 1024 * 1024 }, (err, stdout) => {
      if (err || !stdout) {
        return resolve(existing);
      }
      try {
        const data = JSON.parse(stdout);
        const streams = data.streams || [];
        const videoStream = streams.find((s) => s.codec_type === "video");
        const audioStreams = streams.filter((s) => s.codec_type === "audio");
        const audioStream = audioStreams[audioIndex];
        const videoCodec = videoStream?.codec_name || existing.videoCodec;
        const duration = parseDurationValue(data.format?.duration) || existing.duration;
        if (videoCodec) {
          const safeFileId = sanitizeId(fileId);
          const metaFile = path2.join(META_CACHE_DIR, `${safeFileId}.json`);
          if (fs2.existsSync(metaFile)) {
            try {
              const disk = JSON.parse(fs2.readFileSync(metaFile, "utf8"));
              if (!disk.videoCodec) {
                disk.videoCodec = videoCodec;
                if (!disk.duration && duration > 0) disk.duration = duration;
                fs2.writeFileSync(metaFile, JSON.stringify(disk), "utf8");
              }
            } catch {
            }
          }
        }
        resolve({
          audioCodec: audioStream?.codec_name || existing.audioCodec,
          audioChannels: typeof audioStream?.channels === "number" ? audioStream.channels : existing.audioChannels,
          videoCodec,
          duration
        });
      } catch {
        resolve(existing);
      }
    });
  });
}
function getAudioArgs(codec, channels) {
  const normalized = (codec || "").toLowerCase();
  if (["aac", "mp3", "flac", "opus"].includes(normalized)) {
    return ["-c:a", "copy"];
  }
  let bitrate = "320k";
  if (channels !== null && channels > 0) {
    if (channels === 1) bitrate = "128k";
    else if (channels === 2) bitrate = "192k";
    else bitrate = "320k";
  }
  return ["-c:a", "aac", "-b:a", bitrate];
}
function probeKeyframeStart(fileId, token, target) {
  return new Promise((resolve) => {
    const driveUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
    const headersParam = `Authorization: Bearer ${token}\r
`;
    const from = Math.max(0, target).toFixed(3);
    const args = [
      "-v",
      "error",
      "-headers",
      headersParam,
      "-seekable",
      "1",
      "-multiple_requests",
      "1",
      "-rw_timeout",
      "15000000",
      "-read_intervals",
      `${from}%+4`,
      "-select_streams",
      "v:0",
      "-show_entries",
      "frame=pts_time,key_frame,flags",
      "-of",
      "json",
      driveUrl
    ];
    execFile("ffprobe", args, { timeout: 12e3, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err || !stdout) return resolve(null);
      try {
        const data = JSON.parse(stdout);
        const frames = Array.isArray(data.frames) ? data.frames : [];
        for (const frame of frames) {
          const isKey = frame.key_frame === 1 || typeof frame.flags === "string" && frame.flags.includes("K");
          if (!isKey) continue;
          const pts = parseDurationValue(frame.pts_time);
          if (!isFinite(pts) || pts < 0) continue;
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
function parseBatchPlaylist(batch) {
  if (!fs2.existsSync(batch.playlistPath)) {
    return { hasEndList: false };
  }
  try {
    const raw = fs2.readFileSync(batch.playlistPath, "utf8");
    const segments = [];
    let duration = 0;
    const lines = raw.split(/\r?\n/);
    let pendingDur = null;
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith("#EXTINF:")) {
        const val = parseFloat(trimmed.slice(8));
        pendingDur = isNaN(val) ? HLS_SEGMENT_DURATION : val;
      } else if (/^seg_\d{5,}\.m4s$/.test(trimmed)) {
        const segDur = pendingDur !== null ? pendingDur : HLS_SEGMENT_DURATION;
        if (fs2.existsSync(path2.join(batch.dir, trimmed))) {
          segments.push({ duration: segDur, filename: trimmed });
          duration += segDur;
        }
        pendingDur = null;
      }
    }
    batch.segments = segments;
    batch.duration = duration;
    batch.hasInit = raw.includes("init.mp4") && fs2.existsSync(path2.join(batch.dir, "init.mp4"));
    return { hasEndList: raw.includes("#EXT-X-ENDLIST") };
  } catch {
    return { hasEndList: false };
  }
}
function refreshSessionProgress(session) {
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
function isAuthorizedForSession(req, url, session) {
  if (extractEffectiveToken(req, url.searchParams.get("token"))) {
    return true;
  }
  const key = url.searchParams.get("k");
  if (session && key && key.length === session.sessionKey.length) {
    try {
      return crypto.timingSafeEqual(Buffer.from(key), Buffer.from(session.sessionKey));
    } catch {
      return false;
    }
  }
  return false;
}
function buildMasterPlaylist(session) {
  refreshSessionProgress(session);
  const encodedSession = encodeURIComponent(session.id);
  const keyParam = `&k=${encodeURIComponent(session.sessionKey)}`;
  let maxTargetDur = HLS_SEGMENT_DURATION;
  for (const batch of session.batches) {
    for (const seg of batch.segments) {
      if (seg.duration > maxTargetDur) maxTargetDur = seg.duration;
    }
  }
  const lines = [
    "#EXTM3U",
    "#EXT-X-VERSION:7",
    `#EXT-X-TARGETDURATION:${Math.max(1, Math.ceil(maxTargetDur))}`,
    "#EXT-X-MEDIA-SEQUENCE:0",
    "#EXT-X-PLAYLIST-TYPE:EVENT",
    "#EXT-X-INDEPENDENT-SEGMENTS"
  ];
  let emittedAnyBatch = false;
  for (const batch of session.batches) {
    if (!batch.hasInit || batch.segments.length === 0) continue;
    if (emittedAnyBatch) {
      lines.push("#EXT-X-DISCONTINUITY");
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
    lines.push("#EXT-X-ENDLIST");
  }
  return lines.join("\n") + "\n";
}
function getActiveBatch(session) {
  for (let i = session.batches.length - 1; i >= 0; i--) {
    const b = session.batches[i];
    if (b.process && b.process.exitCode === null && !b.isFinished) {
      return b;
    }
  }
  return null;
}
function stopBatchProcess(batch, forWindowCap) {
  batch.stoppedForWindow = forWindowCap;
  batch.isKilled = !forWindowCap;
  batch.isFinished = true;
  if (batch.process && batch.process.exitCode === null) {
    try {
      batch.process.kill("SIGKILL");
    } catch {
    }
  }
  batch.process = null;
}
function killSessionProcesses(session) {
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
function removeSessionDir(session) {
  try {
    if (fs2.existsSync(session.dir)) {
      fs2.rmSync(session.dir, { recursive: true, force: true });
    }
  } catch {
  }
}
function destroySession(session) {
  killSessionProcesses(session);
  removeSessionDir(session);
  sessions.delete(session.id);
}
function getPlayheadRelative(session) {
  const hasRecentHeartbeat = Date.now() - session.lastHeartbeatAt < 2e4;
  if (hasRecentHeartbeat) {
    return Math.max(0, session.clientTime - session.startTime);
  }
  return session.highestRequestedSeg * HLS_SEGMENT_DURATION;
}
function spawnBatch(session, requestedStart) {
  const batchIndex = session.nextBatchIndex++;
  const dir = path2.join(session.dir, `b${batchIndex}`);
  if (!fs2.existsSync(dir)) {
    fs2.mkdirSync(dir, { recursive: true });
  }
  const batch = {
    index: batchIndex,
    dir,
    playlistPath: path2.join(dir, "stream.m3u8"),
    requestedStart,
    segments: [],
    duration: 0,
    hasInit: false,
    process: null,
    isFinished: false,
    stoppedForWindow: false,
    isKilled: false,
    hasRetriedAuth: false,
    stderrTail: "",
    exitCode: null,
    startedAt: Date.now()
  };
  session.batches.push(batch);
  session.isPausedAtWindowCap = false;
  session.error = null;
  const driveUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(session.fileId)}?alt=media`;
  const headersParam = `Authorization: Bearer ${session.token}\r
`;
  const audioArgs = getAudioArgs(session.audioCodec, session.audioChannels);
  const videoTagArgs = [];
  if (session.hasVideoHevc) {
    videoTagArgs.push("-tag:v", "hvc1");
  }
  const effectiveSeek = batchIndex === 0 ? requestedStart : requestedStart + 0.05;
  const ffmpegArgs = [
    "-loglevel",
    "warning",
    "-reconnect",
    "1",
    "-reconnect_streamed",
    "1",
    "-reconnect_on_network_error",
    "1",
    "-reconnect_delay_max",
    "2",
    "-rw_timeout",
    "15000000",
    "-multiple_requests",
    "1",
    "-tcp_nodelay",
    "1",
    "-recv_buffer_size",
    "16777216",
    "-analyzeduration",
    "4000000",
    "-probesize",
    "10000000",
    "-noaccurate_seek",
    "-ss",
    effectiveSeek.toFixed(3),
    "-headers",
    headersParam,
    "-i",
    driveUrl,
    "-map",
    "0:v:0",
    "-map",
    `0:a:${session.audioIndex}`,
    "-c:v",
    "copy",
    ...videoTagArgs,
    ...audioArgs,
    "-avoid_negative_ts",
    "make_zero",
    "-max_muxing_queue_size",
    "4096",
    "-f",
    "hls",
    "-hls_time",
    HLS_SEGMENT_DURATION.toString(),
    "-hls_list_size",
    "0",
    "-hls_playlist_type",
    "event",
    "-hls_segment_type",
    "fmp4",
    "-hls_fmp4_init_filename",
    "init.mp4",
    "-hls_flags",
    "independent_segments+temp_file",
    "-hls_segment_filename",
    path2.join(dir, "seg_%05d.m4s"),
    batch.playlistPath
  ];
  const proc = spawn("ffmpeg", ffmpegArgs);
  batch.process = proc;
  proc.stderr?.on("data", (chunk) => {
    const text = chunk.toString();
    batch.stderrTail = (batch.stderrTail + text).slice(-2e3);
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (trimmed.includes("Discarding stream metadata") || trimmed.includes("clamping to max") || /Packet duration:\s*-\d+\s*\/\s*dts:.*is out of range/i.test(trimmed)) {
        continue;
      }
      console.warn(`[Nebula HLS ${session.id}/b${batchIndex}]`, trimmed);
    }
  });
  proc.on("error", (err) => {
    console.error(`[Nebula HLS ${session.id}/b${batchIndex}] Spawn error:`, err);
    if (session.segmentCount === 0) {
      session.error = `FFmpeg error: ${err.message}`;
    }
  });
  proc.on("close", async (code) => {
    batch.exitCode = code;
    batch.process = null;
    batch.isFinished = true;
    parseBatchPlaylist(batch);
    refreshSessionProgress(session);
    if (batch.stoppedForWindow || batch.isKilled || session.isKilled) {
      return;
    }
    const looksLike401 = /401|Unauthorized|Server returned 401/i.test(batch.stderrTail);
    if (looksLike401 && batch.segments.length === 0 && !batch.hasRetriedAuth && session.lastReq) {
      batch.hasRetriedAuth = true;
      try {
        const freshToken = await handleGoogleDrive401(session.lastReq);
        if (freshToken && !session.isKilled) {
          session.token = freshToken;
          session.batches = session.batches.filter((b) => b !== batch);
          try {
            fs2.rmSync(batch.dir, { recursive: true, force: true });
          } catch {
          }
          console.log(`[Nebula HLS ${session.id}] Refreshed Google token after 401, retrying batch`);
          spawnBatch(session, requestedStart);
          return;
        }
      } catch {
      }
    }
    const absCachedEnd = session.startTime + session.cachedDuration;
    const reachedRealEnd = session.expectedDuration > 0 ? absCachedEnd >= session.expectedDuration - 10 : code === 0 && batch.segments.length > 0;
    if (reachedRealEnd) {
      session.isComplete = true;
      session.isPausedAtWindowCap = false;
      session.consecutiveFailures = 0;
      return;
    }
    if (batch.segments.length === 0) {
      session.consecutiveFailures++;
      session.nextRetryAt = Date.now() + 2e3 * session.consecutiveFailures;
      session.batches = session.batches.filter((b) => b !== batch);
      try {
        fs2.rmSync(batch.dir, { recursive: true, force: true });
      } catch {
      }
      if (session.segmentCount === 0 || session.consecutiveFailures >= MAX_CONSECUTIVE_BATCH_FAILURES) {
        session.error = batch.stderrTail.trim() || `FFmpeg exited with code ${code}`;
      }
      return;
    }
    session.consecutiveFailures = 0;
    session.nextRetryAt = Date.now() + 500;
    evaluateWindow(session);
  });
}
function evaluateWindow(session) {
  if (session.isComplete || session.isKilled) return;
  refreshSessionProgress(session);
  if (session.expectedDuration > 0 && session.startTime + session.cachedDuration >= session.expectedDuration - 10) {
    const active2 = getActiveBatch(session);
    if (active2) stopBatchProcess(active2, true);
    session.isComplete = true;
    session.isPausedAtWindowCap = false;
    return;
  }
  const playheadRel = getPlayheadRelative(session);
  const aheadSeconds = session.cachedDuration - playheadRel;
  const active = getActiveBatch(session);
  if (active && aheadSeconds >= LOOKAHEAD_SECONDS) {
    parseBatchPlaylist(active);
    refreshSessionProgress(session);
    if (session.cachedDuration - playheadRel >= LOOKAHEAD_SECONDS) {
      stopBatchProcess(active, true);
      session.isPausedAtWindowCap = true;
    }
    return;
  }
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
function startSessionMonitor(session) {
  if (session.monitorTimer) clearInterval(session.monitorTimer);
  session.monitorTimer = setInterval(() => {
    evaluateWindow(session);
  }, 1e3);
  if (typeof session.monitorTimer.unref === "function") {
    session.monitorTimer.unref();
  }
}
function computeDirSize(dirPath) {
  let total = 0;
  try {
    if (!fs2.existsSync(dirPath)) return 0;
    for (const entry of fs2.readdirSync(dirPath)) {
      const full = path2.join(dirPath, entry);
      try {
        const st = fs2.statSync(full);
        if (st.isDirectory()) total += computeDirSize(full);
        else if (st.isFile()) total += st.size;
      } catch {
      }
    }
  } catch {
  }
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
    if (now - s.lastAccess < 3e4) continue;
    totalBytes -= s.totalBytes;
    destroySession(s);
  }
}
var reaperTimer = setInterval(enforceCacheLimits, 6e4);
if (typeof reaperTimer.unref === "function") {
  reaperTimer.unref();
}
function cleanupAllSessions() {
  for (const session of Array.from(sessions.values())) {
    killSessionProcesses(session);
  }
}
process.on("exit", cleanupAllSessions);
process.on("SIGINT", () => {
  cleanupAllSessions();
  process.exit(0);
});
process.on("SIGTERM", () => {
  cleanupAllSessions();
  process.exit(0);
});
function findReusableSession(fileId, audioIndex, startTime) {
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
function supersedeOldSessions(fileId, audioIndex, keepSessionId) {
  for (const s of Array.from(sessions.values())) {
    if (s.fileId === fileId && s.audioIndex === audioIndex && s.id !== keepSessionId) {
      destroySession(s);
    }
  }
  const active = Array.from(sessions.values()).filter((s) => s.id !== keepSessionId).sort((a, b) => a.lastAccess - b.lastAccess);
  while (active.length >= MAX_ACTIVE_SESSIONS) {
    const oldest = active.shift();
    if (oldest) destroySession(oldest);
  }
}
function waitForFirstSegment(session, timeoutMs, res) {
  return new Promise((resolve) => {
    const started = Date.now();
    let aborted = false;
    const onClose = () => {
      if (!res.writableEnded) {
        aborted = true;
      }
    };
    res.on("close", onClose);
    const check = () => {
      if (aborted) {
        res.off?.("close", onClose);
        resolve(false);
        return;
      }
      refreshSessionProgress(session);
      const firstBatch = session.batches[0];
      if (firstBatch && firstBatch.hasInit && firstBatch.segments.length >= 1) {
        res.off?.("close", onClose);
        resolve(true);
        return;
      }
      if (session.error || session.isComplete && session.segmentCount === 0) {
        res.off?.("close", onClose);
        resolve(false);
        return;
      }
      if (Date.now() - started >= timeoutMs) {
        res.off?.("close", onClose);
        resolve(false);
        return;
      }
      setTimeout(check, 120);
    };
    check();
  });
}
function waitForFile(filePath, batch, session, timeoutMs, res) {
  return new Promise((resolve) => {
    const started = Date.now();
    let aborted = false;
    const onClose = () => {
      if (!res.writableEnded) {
        aborted = true;
      }
    };
    res.on("close", onClose);
    const check = () => {
      if (aborted) {
        res.off?.("close", onClose);
        resolve(false);
        return;
      }
      if (fs2.existsSync(filePath)) {
        res.off?.("close", onClose);
        resolve(true);
        return;
      }
      if (session.isKilled || !batch || batch.isFinished || !batch.process) {
        res.off?.("close", onClose);
        resolve(fs2.existsSync(filePath));
        return;
      }
      if (Date.now() - started >= timeoutMs) {
        res.off?.("close", onClose);
        resolve(false);
        return;
      }
      setTimeout(check, 100);
    };
    check();
  });
}
function setCorsHeaders(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, HEAD, OPTIONS");
  res.setHeader(
    "Access-Control-Expose-Headers",
    "X-Nebula-Session, X-Nebula-Start-Time, X-Nebula-Cached-End, X-Nebula-Throttled, X-Nebula-Complete"
  );
}
async function handleHlsRoutes(req, res) {
  const rawUrl = req.url || "";
  if (!rawUrl.startsWith("/api/hls/")) return false;
  setCorsHeaders(res);
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return true;
  }
  const url = new URL(rawUrl, `http://${req.headers.host || "localhost:3000"}`);
  const pathname = url.pathname;
  if (pathname === "/api/hls/playlist.m3u8") {
    const fileId = url.searchParams.get("fileId") || "";
    const audioIndex = Math.max(0, parseInt(url.searchParams.get("audioIndex") || "0", 10) || 0);
    const startTime = Math.max(0, Math.floor(parseFloat(url.searchParams.get("startTime") || "0") || 0));
    const existingSessionId = url.searchParams.get("session") || "";
    const token = await getOrRefreshToken(req, url.searchParams.get("token"));
    if (!fileId || !token) {
      res.statusCode = 400;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: "Missing required fileId or token" }));
      return true;
    }
    let session = null;
    let keyStartProbe = null;
    if (existingSessionId && sessions.has(existingSessionId)) {
      const candidate = sessions.get(existingSessionId);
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
      const runId = crypto.randomBytes(4).toString("hex");
      const sessionId = `${safeFile}_a${audioIndex}_s${startTime}_${runId}`;
      const dir = path2.join(HLS_CACHE_ROOT, sessionId);
      session = {
        id: sessionId,
        fileId,
        audioIndex,
        startTime,
        requestedStart: startTime,
        expectedDuration: meta.duration,
        dir,
        token,
        sessionKey: crypto.randomBytes(12).toString("hex"),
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
        hasVideoHevc: (meta.videoCodec || "").toLowerCase() === "hevc",
        audioCodec: meta.audioCodec,
        audioChannels: meta.audioChannels,
        isPausedAtWindowCap: false,
        lastReq: req
      };
      supersedeOldSessions(fileId, audioIndex, sessionId);
      sessions.set(sessionId, session);
      spawnBatch(session, startTime);
      startSessionMonitor(session);
      keyStartProbe = probeKeyframeStart(fileId, token, startTime);
    }
    session.lastAccess = Date.now();
    evaluateWindow(session);
    const ready = await waitForFirstSegment(session, FIRST_SEGMENT_TIMEOUT_MS, res);
    if (!ready) {
      if (!res.headersSent) {
        res.statusCode = session.error ? 502 : 504;
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            error: session.error || "Timed out waiting for initial HLS segment from Google Drive"
          })
        );
      }
      return true;
    }
    if (keyStartProbe) {
      let probeTimer = null;
      const keyStart = await Promise.race([
        keyStartProbe,
        new Promise((resolve) => {
          probeTimer = setTimeout(() => resolve(null), 5e3);
        })
      ]);
      if (probeTimer) clearTimeout(probeTimer);
      if (keyStart !== null && Number.isFinite(keyStart) && keyStart >= 0 && !session.isKilled && Math.abs(keyStart - session.startTime) > 0.25) {
        const roundedStart = Math.round(keyStart * 1e3) / 1e3;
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
    res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.setHeader("X-Nebula-Session", session.id);
    res.setHeader("X-Nebula-Start-Time", session.startTime.toString());
    res.setHeader("X-Nebula-Cached-End", cachedEnd.toFixed(2));
    res.setHeader("X-Nebula-Throttled", session.isPausedAtWindowCap ? "1" : "0");
    res.setHeader("X-Nebula-Complete", session.isComplete ? "1" : "0");
    res.end(playlist);
    return true;
  }
  if (pathname === "/api/hls/segment") {
    const sessionId = url.searchParams.get("session") || "";
    const batchParam = url.searchParams.get("batch") || "0";
    const file = url.searchParams.get("file") || "";
    if (!/^[a-zA-Z0-9_-]+$/.test(sessionId) || !/^\d+$/.test(batchParam) || !isSafeFilename(file)) {
      res.statusCode = 400;
      res.setHeader("Content-Type", "text/plain");
      res.end("Invalid session, batch, or filename");
      return true;
    }
    const session = sessions.get(sessionId);
    if (!isAuthorizedForSession(req, url, session)) {
      res.statusCode = 401;
      res.setHeader("Content-Type", "text/plain");
      res.end("Unauthorized");
      return true;
    }
    if (!session) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "text/plain");
      res.end("HLS session not found or expired");
      return true;
    }
    const batchIdx = parseInt(batchParam, 10);
    const batch = session.batches.find((b) => b.index === batchIdx);
    if (!batch) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "text/plain");
      res.end("HLS batch not found");
      return true;
    }
    session.lastAccess = Date.now();
    const segMatch = file.match(/^seg_(\d+)\.m4s$/);
    if (segMatch) {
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
    const filePath = path2.join(batch.dir, file);
    if (!fs2.existsSync(filePath)) {
      const ready = await waitForFile(filePath, batch, session, SEGMENT_WAIT_TIMEOUT_MS, res);
      if (!ready || !fs2.existsSync(filePath)) {
        if (!res.headersSent) {
          res.statusCode = session.isComplete || batch.isFinished ? 404 : 504;
          res.setHeader("Content-Type", "text/plain");
          res.end("Segment unavailable");
        }
        return true;
      }
    }
    try {
      const stat = fs2.statSync(filePath);
      res.statusCode = 200;
      res.setHeader("Content-Type", "video/mp4");
      res.setHeader("Content-Length", stat.size);
      res.setHeader("Cache-Control", "public, max-age=86400, immutable");
      res.setHeader("X-Nebula-Session", session.id);
      res.setHeader("X-Nebula-Cached-End", (session.startTime + session.cachedDuration).toFixed(2));
      if (req.method === "HEAD") {
        res.end();
        return true;
      }
      const stream = fs2.createReadStream(filePath);
      stream.on("error", () => {
        if (!res.writableEnded) res.end();
      });
      res.on("close", () => stream.destroy());
      stream.pipe(res);
    } catch {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end("Failed to read segment");
      }
    }
    return true;
  }
  if (pathname === "/api/hls/status") {
    const sessionId = url.searchParams.get("session") || "";
    const currentTimeParam = url.searchParams.get("currentTime");
    if (!extractEffectiveToken(req, url.searchParams.get("token"))) {
      res.statusCode = 401;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return true;
    }
    const session = sessions.get(sessionId);
    if (!session) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: "Session not found" }));
      return true;
    }
    session.lastAccess = Date.now();
    session.lastReq = req;
    if (currentTimeParam !== null && currentTimeParam !== "") {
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
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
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
        error: session.error
      })
    );
    return true;
  }
  if (pathname === "/api/hls/stop") {
    const sessionId = url.searchParams.get("session") || "";
    if (!extractEffectiveToken(req, url.searchParams.get("token"))) {
      res.statusCode = 401;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return true;
    }
    const session = sessions.get(sessionId);
    if (session) {
      destroySession(session);
    }
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ ok: true }));
    return true;
  }
  res.statusCode = 404;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ error: "Unknown HLS endpoint" }));
  return true;
}

// mediaProxy.ts
function getLocalNetworkIp() {
  try {
    const interfaces = os.networkInterfaces();
    const candidates = [];
    for (const [name, ifaceList] of Object.entries(interfaces)) {
      if (!ifaceList) continue;
      const isVirtual = /^(docker|vbox|br-|tun|tap|virbr|dummy|lo)/i.test(name);
      for (const iface of ifaceList) {
        if (iface.family === "IPv4" && !iface.internal) {
          if (!isVirtual) {
            candidates.unshift({ name, address: iface.address });
          } else {
            candidates.push({ name, address: iface.address });
          }
        }
      }
    }
    const preferred = candidates.find((c) => /^(wl|wlan|en|eth|wi-fi|ethernet)/i.test(c.name));
    return preferred ? preferred.address : candidates[0]?.address || "127.0.0.1";
  } catch {
    return "127.0.0.1";
  }
}
var trackMetadataCache = /* @__PURE__ */ new Map();
var metaCacheDir = path3.resolve(".cache", "metadata");
if (!fs3.existsSync(metaCacheDir)) {
  try {
    fs3.mkdirSync(metaCacheDir, { recursive: true });
  } catch {
  }
}
function parseDuration(val) {
  if (!val) return 0;
  if (typeof val === "number") return isFinite(val) && !isNaN(val) ? val : 0;
  if (typeof val !== "string") return 0;
  const trimmed = val.trim();
  if (trimmed.includes(":")) {
    const parts = trimmed.split(":");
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
function safeCacheName(raw) {
  return String(raw || "").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 120);
}
function isValidWebVtt(contents) {
  if (!contents || contents.length < 16) return false;
  const str = contents.toString("utf8", 0, Math.min(contents.length, 512));
  return str.startsWith("WEBVTT") && contents.includes(Buffer.from("-->"));
}
function getAudioTrackCodec(fileId, audioIndex) {
  const cached = trackMetadataCache.get(fileId);
  if (cached?.audioTracks && cached.audioTracks[audioIndex]) {
    return cached.audioTracks[audioIndex].codec;
  }
  const metaCacheFile = path3.join(metaCacheDir, `${safeCacheName(fileId)}.json`);
  if (fs3.existsSync(metaCacheFile)) {
    try {
      const fileData = JSON.parse(fs3.readFileSync(metaCacheFile, "utf8"));
      if (fileData.audioTracks && fileData.audioTracks[audioIndex]) {
        return fileData.audioTracks[audioIndex].codec;
      }
    } catch {
    }
  }
  return null;
}
function sendJson(res, status, payload, cacheControl) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (cacheControl) res.setHeader("Cache-Control", cacheControl);
  res.end(JSON.stringify(payload));
}
async function handleApiRequest(req, res, next) {
  const rawUrl = req.url || "";
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, HEAD, OPTIONS");
    res.end();
    return;
  }
  if (rawUrl.startsWith("/api/auth/")) {
    const handled = await handleAuthRoutes(req, res);
    if (handled) return;
  }
  if (rawUrl.startsWith("/api/hls/")) {
    const handled = await handleHlsRoutes(req, res);
    if (handled) return;
  }
  if (rawUrl.startsWith("/api/config") || rawUrl.startsWith("/api/network")) {
    const localIp = getLocalNetworkIp();
    const hostHeader = req.headers.host || "";
    const port = hostHeader.includes(":") ? parseInt(hostHeader.split(":")[1], 10) : process.env.PORT ? parseInt(process.env.PORT, 10) : 3e3;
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
        networkUrl: `http://${localIp}:${port}`
      },
      "no-cache"
    );
    return;
  }
  if (rawUrl.startsWith("/api/tracks")) {
    try {
      const url = new URL(rawUrl, `http://${req.headers.host || "localhost:3000"}`);
      const fileId = url.searchParams.get("fileId");
      const token = await getOrRefreshToken(req, url.searchParams.get("token"));
      if (!fileId || !token) {
        sendJson(res, 400, { error: "Missing fileId or token" });
        return;
      }
      const cached = trackMetadataCache.get(fileId);
      if (cached && cached.videoCodec && Date.now() - cached.timestamp < 3600 * 24 * 1e3) {
        sendJson(res, 200, {
          audioTracks: cached.audioTracks,
          subtitleTracks: cached.subtitleTracks,
          duration: cached.duration || 0,
          videoCodec: cached.videoCodec
        });
        return;
      }
      const metaCacheFile = path3.join(metaCacheDir, `${safeCacheName(fileId)}.json`);
      if (fs3.existsSync(metaCacheFile)) {
        try {
          const diskContent = fs3.readFileSync(metaCacheFile, "utf-8");
          const parsed = JSON.parse(diskContent);
          if (parsed && parsed.videoCodec && (parsed.audioTracks || parsed.duration > 0)) {
            trackMetadataCache.set(fileId, {
              audioTracks: parsed.audioTracks || [],
              subtitleTracks: parsed.subtitleTracks || [],
              duration: parsed.duration || 0,
              videoCodec: parsed.videoCodec,
              timestamp: Date.now()
            });
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/json");
            res.setHeader("Access-Control-Allow-Origin", "*");
            res.end(diskContent);
            return;
          }
        } catch (diskErr) {
          console.warn("[metadata cache read error]", diskErr);
        }
      }
      const driveUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
      const headersParam = `Authorization: Bearer ${token}\r
`;
      execFile2(
        "ffprobe",
        [
          "-headers",
          headersParam,
          "-seekable",
          "1",
          "-multiple_requests",
          "1",
          "-v",
          "quiet",
          "-print_format",
          "json",
          "-show_streams",
          "-show_format",
          driveUrl
        ],
        { timeout: 25e3, maxBuffer: 15 * 1024 * 1024 },
        (err, stdout) => {
          if (err || !stdout) {
            console.warn("[ffprobe] Could not probe streams:", err?.message);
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
                const d = parseDuration(s.duration) || parseDuration(s.tags?.DURATION) || parseDuration(s.tags?.duration) || parseDuration(s.tags?.["DURATION-eng"]) || parseDuration(s.tags?.["DURATION-und"]);
                if (d > probedDuration) probedDuration = d;
              }
            }
            if (probedDuration <= 0) {
              const formatTagDur = parseDuration(format.tags?.DURATION) || parseDuration(format.tags?.duration);
              if (formatTagDur > probedDuration) probedDuration = formatTagDur;
            }
            const videoStream = streams.find((s) => s.codec_type === "video");
            const audioStreams = streams.filter((s) => s.codec_type === "audio");
            const subtitleStreams = streams.filter((s) => s.codec_type === "subtitle");
            const audioTracks = audioStreams.map((s, idx) => {
              const lang = s.tags?.language || s.tags?.LANGUAGE || "und";
              const title = s.tags?.title || s.tags?.TITLE || `Track ${idx + 1}`;
              const channels = s.channels ? `${s.channels}ch` : "";
              const codec = (s.codec_name || "").toUpperCase();
              return {
                id: idx,
                streamIndex: s.index,
                codec: s.codec_name,
                channels: s.channels,
                language: lang,
                label: `${title} (${lang.toUpperCase()} \u2022 ${codec}${channels ? " \u2022 " + channels : ""})`
              };
            });
            const subtitleTracks = subtitleStreams.map((s, idx) => {
              const lang = s.tags?.language || s.tags?.LANGUAGE || "und";
              const title = s.tags?.title || s.tags?.TITLE || `Subtitle ${idx + 1}`;
              const codec = (s.codec_name || "").toUpperCase();
              const isBitmap = ["hdmv_pgs_subtitle", "dvd_subtitle", "dvb_subtitle"].includes(s.codec_name);
              return {
                id: idx,
                streamIndex: s.index,
                codec: s.codec_name,
                language: lang,
                isBitmap,
                label: `${title} (${lang.toUpperCase()} \u2022 ${codec}${isBitmap ? " [PGS Bitmap]" : ""})`
              };
            });
            const metaPayload = {
              audioTracks,
              subtitleTracks,
              duration: probedDuration,
              videoCodec: videoStream?.codec_name || void 0
            };
            trackMetadataCache.set(fileId, { ...metaPayload, timestamp: Date.now() });
            fs3.writeFile(metaCacheFile, JSON.stringify(metaPayload), () => {
            });
            sendJson(res, 200, metaPayload);
          } catch (parseErr) {
            console.error("[ffprobe parse error]:", parseErr);
            sendJson(res, 200, { audioTracks: [], subtitleTracks: [], duration: 0 });
          }
        }
      );
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
    return;
  }
  if (rawUrl.startsWith("/api/subtitles")) {
    try {
      const url = new URL(rawUrl, `http://${req.headers.host || "localhost:3000"}`);
      const fileId = url.searchParams.get("fileId");
      const streamIndex = url.searchParams.get("streamIndex");
      const isBitmap = url.searchParams.get("isBitmap") === "true";
      const token = await getOrRefreshToken(req, url.searchParams.get("token"));
      const streamIdx = parseInt(streamIndex || "", 10);
      if (!fileId || !token || streamIndex === null || isNaN(streamIdx) || streamIdx < 0) {
        res.statusCode = 400;
        res.setHeader("Content-Type", "text/plain");
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.end("Missing fileId, streamIndex, or token");
        return;
      }
      if (isBitmap) {
        res.statusCode = 200;
        res.setHeader("Content-Type", "text/vtt; charset=utf-8");
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.end("WEBVTT\n\n00:00:01.000 --> 00:00:10.000\n[PGS/Bitmap Subtitle: Please choose a text subtitle track or upload .srt]\n\n");
        return;
      }
      const cacheDir = path3.resolve(".cache", "subtitles");
      if (!fs3.existsSync(cacheDir)) {
        try {
          fs3.mkdirSync(cacheDir, { recursive: true });
        } catch {
        }
      }
      const cacheFile = path3.join(cacheDir, `${safeCacheName(fileId)}_${streamIdx}.vtt`);
      if (fs3.existsSync(cacheFile) && fs3.statSync(cacheFile).size > 30) {
        try {
          const cached = fs3.readFileSync(cacheFile);
          if (isValidWebVtt(cached)) {
            res.statusCode = 200;
            res.setHeader("Content-Type", "text/vtt; charset=utf-8");
            res.setHeader("Access-Control-Allow-Origin", "*");
            res.setHeader("Cache-Control", "public, max-age=86400");
            res.setHeader("Content-Length", cached.length.toString());
            res.end(cached);
            return;
          }
          fs3.unlinkSync(cacheFile);
        } catch {
        }
      }
      const driveUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
      const headersParam = `Authorization: Bearer ${token}\r
`;
      res.statusCode = 200;
      res.setHeader("Content-Type", "text/vtt; charset=utf-8");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Transfer-Encoding", "chunked");
      const ffmpeg = spawn2("ffmpeg", [
        "-loglevel",
        "error",
        "-reconnect",
        "1",
        "-reconnect_streamed",
        "1",
        "-reconnect_on_network_error",
        "1",
        "-reconnect_delay_max",
        "2",
        "-headers",
        headersParam,
        "-i",
        driveUrl,
        "-map",
        `0:${streamIdx}`,
        "-vn",
        "-an",
        "-c:s",
        "webvtt",
        "-f",
        "webvtt",
        "pipe:1"
      ]);
      const chunks = [];
      ffmpeg.stdout.on("data", (c) => {
        chunks.push(c);
        if (!res.writableEnded) {
          res.write(c);
          if (typeof res.flush === "function") {
            res.flush();
          }
        }
      });
      ffmpeg.stderr.on("data", (d) => {
        console.warn("[ffmpeg-sub]", d.toString().trim());
      });
      ffmpeg.on("close", (code) => {
        const fullData = Buffer.concat(chunks);
        if (code === 0 && isValidWebVtt(fullData)) {
          const tempFile = `${cacheFile}.tmp.${Date.now()}`;
          try {
            fs3.writeFileSync(tempFile, fullData);
            fs3.renameSync(tempFile, cacheFile);
          } catch (e) {
            console.warn("[subtitle cache write error]", e);
          }
        }
        if (!res.writableEnded) {
          res.end();
        }
      });
      ffmpeg.on("error", (err) => {
        console.error("[ffmpeg subtitle extraction error]", err);
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end("WEBVTT\n\n");
        } else if (!res.writableEnded) {
          res.end();
        }
      });
      const stopSubtitleExtraction = () => {
        if (!res.writableEnded) {
          try {
            ffmpeg.kill("SIGKILL");
          } catch {
          }
        }
      };
      res.on("close", stopSubtitleExtraction);
    } catch {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "text/vtt");
        res.end("WEBVTT\n\n");
      } else if (!res.writableEnded) {
        res.end();
      }
    }
    return;
  }
  if (rawUrl.startsWith("/api/thumbnail")) {
    try {
      const url = new URL(rawUrl, `http://${req.headers.host || "localhost:3000"}`);
      const fileId = url.searchParams.get("fileId");
      const googleThumbnailUrl = url.searchParams.get("url");
      const token = await getOrRefreshToken(req, url.searchParams.get("token"));
      if (!fileId) {
        res.statusCode = 400;
        res.end("Missing fileId");
        return;
      }
      const cacheDir = path3.resolve(".cache", "thumbnails");
      if (!fs3.existsSync(cacheDir)) {
        fs3.mkdirSync(cacheDir, { recursive: true });
      }
      const cacheFile = path3.join(cacheDir, `${safeCacheName(fileId)}.jpg`);
      if (fs3.existsSync(cacheFile) && fs3.statSync(cacheFile).size > 500) {
        res.statusCode = 200;
        res.setHeader("Content-Type", "image/jpeg");
        res.setHeader("Cache-Control", "public, max-age=86400");
        res.setHeader("Access-Control-Allow-Origin", "*");
        fs3.createReadStream(cacheFile).pipe(res);
        return;
      }
      let isTrustedThumbUrl = false;
      if (googleThumbnailUrl && googleThumbnailUrl.startsWith("https://")) {
        try {
          const thumbHost = new URL(googleThumbnailUrl).hostname.toLowerCase();
          isTrustedThumbUrl = /(^|\.)(googleapis\.com|googleusercontent\.com|gstatic\.com|google\.com)$/.test(thumbHost);
        } catch {
        }
      }
      if (googleThumbnailUrl && isTrustedThumbUrl) {
        try {
          const thumbHeaders = {};
          if (token) thumbHeaders["Authorization"] = `Bearer ${token}`;
          const gRes = await fetch(googleThumbnailUrl, { headers: thumbHeaders });
          if (gRes.ok) {
            const buffer = Buffer.from(await gRes.arrayBuffer());
            if (buffer.length > 500) {
              fs3.writeFileSync(cacheFile, buffer);
              res.statusCode = 200;
              res.setHeader("Content-Type", gRes.headers.get("content-type") || "image/jpeg");
              res.setHeader("Cache-Control", "public, max-age=86400");
              res.setHeader("Access-Control-Allow-Origin", "*");
              res.end(buffer);
              return;
            }
          }
        } catch {
        }
      }
      if (!token) {
        res.statusCode = 401;
        res.end("Missing token for thumbnail generation");
        return;
      }
      const driveUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
      const headersParam = `Authorization: Bearer ${token}\r
`;
      const captureFrame = (seekAt, onFail) => {
        const ffmpeg = spawn2("ffmpeg", [
          "-ss",
          seekAt,
          "-headers",
          headersParam,
          "-i",
          driveUrl,
          "-vframes",
          "1",
          "-vf",
          "scale=640:-1",
          "-q:v",
          "3",
          "-f",
          "image2",
          "-c:v",
          "mjpeg",
          "pipe:1"
        ]);
        const chunks = [];
        ffmpeg.stdout.on("data", (c) => chunks.push(c));
        ffmpeg.on("close", (code) => {
          if (code === 0 && chunks.length > 0) {
            const img = Buffer.concat(chunks);
            fs3.writeFile(cacheFile, img, () => {
            });
            if (!res.headersSent) {
              res.statusCode = 200;
              res.setHeader("Content-Type", "image/jpeg");
              res.setHeader("Cache-Control", "public, max-age=86400");
              res.setHeader("Access-Control-Allow-Origin", "*");
              res.end(img);
            }
          } else {
            onFail();
          }
        });
        const stopThumbnail = () => {
          if (!res.writableEnded) ffmpeg.kill("SIGKILL");
        };
        res.on("close", stopThumbnail);
      };
      captureFrame("00:00:10", () => {
        captureFrame("00:00:01", () => {
          if (!res.headersSent) {
            res.statusCode = 404;
            res.end("Thumbnail unavailable");
          }
        });
      });
    } catch (err) {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end(err.message);
      }
    }
    return;
  }
  if (!rawUrl.startsWith("/api/stream")) {
    return next();
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    return next();
  }
  try {
    const url = new URL(rawUrl, `http://${req.headers.host || "localhost:3000"}`);
    const fileId = url.searchParams.get("fileId");
    const audioIndexStr = url.searchParams.get("audioIndex");
    const startTimeStr = url.searchParams.get("startTime");
    let token = await getOrRefreshToken(req, url.searchParams.get("token"));
    if (!fileId || !token) {
      sendJson(res, 400, { error: "Missing required fileId or token" });
      return;
    }
    const driveUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
    if (audioIndexStr !== null && audioIndexStr !== "") {
      const audioIndex = parseInt(audioIndexStr, 10) || 0;
      const startTime = startTimeStr ? Math.max(0, parseFloat(startTimeStr)) : 0;
      const directAudioParam = url.searchParams.get("directAudio");
      const headersParam = `Authorization: Bearer ${token}\r
`;
      res.statusCode = 200;
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Headers", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
      res.setHeader("Cache-Control", "public, max-age=86400, no-transform");
      res.setHeader("Transfer-Encoding", "chunked");
      res.setHeader("Content-Type", "video/mp4");
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      let isPlayable = false;
      if (directAudioParam === "1" || directAudioParam === "true") {
        isPlayable = true;
      } else if (directAudioParam === "0" || directAudioParam === "false") {
        isPlayable = false;
      } else {
        const codec = getAudioTrackCodec(fileId, audioIndex);
        if (codec && ["aac", "opus", "flac", "mp3", "vorbis", "wav"].includes(codec.toLowerCase())) {
          isPlayable = true;
        }
      }
      const audioArgs = isPlayable ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "320k"];
      const ffmpeg = spawn2("ffmpeg", [
        "-loglevel",
        "error",
        "-reconnect",
        "1",
        "-reconnect_streamed",
        "1",
        "-reconnect_on_network_error",
        "1",
        "-reconnect_delay_max",
        "2",
        "-multiple_requests",
        "1",
        "-tcp_nodelay",
        "1",
        "-recv_buffer_size",
        "16777216",
        "-noaccurate_seek",
        "-ss",
        startTime.toString(),
        "-headers",
        headersParam,
        "-i",
        driveUrl,
        "-map",
        "0:v:0",
        "-map",
        `0:a:${audioIndex}`,
        "-c:v",
        "copy",
        ...audioArgs,
        "-avoid_negative_ts",
        "make_zero",
        "-f",
        "mp4",
        "-movflags",
        "frag_keyframe+empty_moov+default_base_moof",
        "-frag_duration",
        "1000000",
        "-max_muxing_queue_size",
        "4096",
        "-flush_packets",
        "1",
        "pipe:1"
      ]);
      ffmpeg.stdout.pipe(res);
      ffmpeg.stderr.on("data", (d) => {
        const s = d.toString();
        if (!s.includes("frame=") && !s.includes("speed=")) {
          console.warn("[ffmpeg-stream]", s.trim());
        }
      });
      let killed = false;
      const stopRemux = () => {
        if (!killed) {
          killed = true;
          try {
            ffmpeg.stdout.destroy();
            ffmpeg.kill("SIGKILL");
          } catch {
          }
        }
      };
      req.on("aborted", stopRemux);
      res.on("close", stopRemux);
      res.on("finish", stopRemux);
      ffmpeg.on("error", (err) => {
        console.error("[ffmpeg remux stream error]", err);
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end(`Transmux error: ${err.message}`);
        }
      });
      return;
    }
    const rangeHeader = req.headers.range;
    const requestHeaders = { Authorization: `Bearer ${token}` };
    if (rangeHeader) requestHeaders["Range"] = rangeHeader;
    let driveRes = await fetch(driveUrl, { method: req.method, headers: requestHeaders });
    if (driveRes.status === 401) {
      const freshToken = await handleGoogleDrive401(req);
      if (freshToken) {
        token = freshToken;
        requestHeaders["Authorization"] = `Bearer ${token}`;
        driveRes = await fetch(driveUrl, { method: req.method, headers: requestHeaders });
        res.setHeader("Set-Cookie", `gdrive_token=${encodeURIComponent(token)}; Max-Age=2592000; Path=/; SameSite=Lax`);
      }
    }
    if (!driveRes.ok && driveRes.status !== 206) {
      const errorText = await driveRes.text();
      console.error(`[Drive Stream Proxy Error] Status: ${driveRes.status}`, errorText);
      res.statusCode = driveRes.status;
      res.setHeader("Content-Type", "text/plain");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.end(`Google Drive Error (${driveRes.status}): ${errorText}`);
      return;
    }
    res.statusCode = driveRes.status;
    let contentType = driveRes.headers.get("content-type") || url.searchParams.get("mimeType") || "video/mp4";
    if (contentType === "application/octet-stream") {
      contentType = url.searchParams.get("mimeType") || "video/mp4";
    }
    res.setHeader("Content-Type", contentType);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "private, no-transform, max-age=3600");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
    const contentRange = driveRes.headers.get("content-range");
    if (contentRange) res.setHeader("Content-Range", contentRange);
    const contentLength = driveRes.headers.get("content-length");
    if (contentLength) res.setHeader("Content-Length", contentLength);
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    if (driveRes.body) {
      const nodeStream = Readable.fromWeb(driveRes.body);
      const stopDirectStream = () => {
        if (!res.writableEnded) nodeStream.destroy();
      };
      req.on("aborted", stopDirectStream);
      res.on("close", stopDirectStream);
      nodeStream.pipe(res);
    } else {
      res.end();
    }
  } catch (err) {
    console.error("[Drive Stream Proxy Exception]", err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader("Content-Type", "text/plain");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.end(`Stream Proxy Error: ${err.message}`);
    }
  }
}

// server.ts
var __filename = fileURLToPath(import.meta.url);
var __dirname = path4.dirname(__filename);
var MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".mp4": "video/mp4",
  ".m4s": "video/mp4",
  ".m3u8": "application/vnd.apple.mpegurl",
  ".webm": "video/webm"
};
function serveStatic(req, res) {
  const distDir = path4.resolve(__dirname, "dist");
  let pathname = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`).pathname;
  if (pathname === "/" || pathname === "") pathname = "/index.html";
  let filePath = path4.join(distDir, pathname);
  if (!fs4.existsSync(filePath) || fs4.statSync(filePath).isDirectory()) {
    filePath = path4.join(distDir, "index.html");
  }
  if (!fs4.existsSync(filePath)) {
    res.statusCode = 404;
    res.end("Not Found. Please run `npm run build` first.");
    return;
  }
  if (filePath.endsWith("index.html")) {
    try {
      let html = fs4.readFileSync(filePath, "utf-8");
      const clientId = process.env.GOOGLE_CLIENT_ID || process.env.VITE_GOOGLE_CLIENT_ID || "";
      const apiKey = process.env.GOOGLE_API_KEY || process.env.VITE_GOOGLE_API_KEY || "";
      const configScript = `
    <script>
      window.process = window.process || { env: {} };
      window.process.env = window.process.env || {};
      window.process.env.GOOGLE_CLIENT_ID = ${JSON.stringify(clientId)};
      window.process.env.GOOGLE_API_KEY = ${JSON.stringify(apiKey)};
      window.NEBULA_CONFIG = {
        GOOGLE_CLIENT_ID: ${JSON.stringify(clientId)},
        GOOGLE_API_KEY: ${JSON.stringify(apiKey)}
      };
    </script>`;
      html = html.replace("</head>", `${configScript}
  </head>`);
      res.statusCode = 200;
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(html);
      return;
    } catch {
    }
  }
  const ext = path4.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  res.statusCode = 200;
  res.setHeader("Content-Type", contentType);
  fs4.createReadStream(filePath).pipe(res);
}
var PORT = parseInt(process.env.PORT || "3000", 10);
var HOST = "0.0.0.0";
var server = http.createServer(async (req, res) => {
  if (req.url && req.url.startsWith("/api/")) {
    try {
      await handleApiRequest(req, res, () => serveStatic(req, res));
    } catch (err) {
      console.error("[API Error]", err);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: err.message }));
      }
    }
  } else {
    serveStatic(req, res);
  }
});
server.listen(PORT, HOST, () => {
  console.log(`
Nebula-Panda Cinema Server running on http://${HOST}:${PORT}`);
});
