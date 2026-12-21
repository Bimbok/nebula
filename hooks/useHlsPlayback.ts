import { useEffect, useRef } from 'react';
import type React from 'react';
import Hls from 'hls.js';

interface UseHlsPlaybackOptions {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  videoId: string;
  selectedAudioIndex: string;
  /**
   * Bumped by the player whenever a seek must establish a brand-new server
   * session. `resumeTime` alone must never be an attach-effect dependency:
   * it also changes when the client adopts the server-reported true start
   * anchor, which must not re-create the engine or the server session.
   */
  streamSeekNonce: number;
  retryNonce: number;
  /** Read by the heartbeat only, never by the attach effect. */
  resumeTime: number;
  hlsPlaylistUrl: string;
  fallbackStreamUrl: string;
  knownTotalDurationRef: React.MutableRefObject<number>;
  isPlayingRef: React.MutableRefObject<boolean>;
  pendingStreamSeekRef: React.MutableRefObject<boolean>;
  seekTargetTimeRef: React.MutableRefObject<number>;
  serverCachedEndRef: React.MutableRefObject<number>;
  onBufferingChange: (buffering: boolean) => void;
  onError: (err: { message: string; code?: number } | null) => void;
  onServerCachedPercentChange: (pct: number) => void;
  onActualStartTime: (startSec: number) => void;
  onRollover: (seekSec: number) => void;
}

export function useHlsPlayback({
  videoRef,
  videoId,
  selectedAudioIndex,
  streamSeekNonce,
  retryNonce,
  resumeTime,
  hlsPlaylistUrl,
  fallbackStreamUrl,
  knownTotalDurationRef,
  isPlayingRef,
  pendingStreamSeekRef,
  seekTargetTimeRef,
  serverCachedEndRef,
  onBufferingChange,
  onError,
  onServerCachedPercentChange,
  onActualStartTime,
  onRollover,
}: UseHlsPlaybackOptions) {
  const hlsRef = useRef<Hls | null>(null);
  const hlsSessionIdRef = useRef<string | null>(null);
  // Survives effect re-runs: the heartbeat effect restarts on every rollover
  // (resumeTime changes), so a local variable would reset the rate limit and
  // allow a rapid session-churn loop when the server keeps failing.
  const lastRolloverAtRef = useRef<number>(0);
  const onActualStartTimeRef = useRef(onActualStartTime);
  const streamTokenRef = useRef<string>('');

  useEffect(() => {
    onActualStartTimeRef.current = onActualStartTime;
  }, [onActualStartTime]);

  // Attach HLS.js engine with 5-minute RAM buffer & 2-minute back buffer
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;

    // The playlist URL encodes the resume base we asked the server for.
    let requestedStart = 0;
    try {
      const parsedUrl = new URL(hlsPlaylistUrl, window.location.origin);
      requestedStart = parseFloat(parsedUrl.searchParams.get('startTime') || '0') || 0;
      streamTokenRef.current = parsedUrl.searchParams.get('token') || '';
    } catch {}

    const previousSessionId = hlsSessionIdRef.current;
    hlsSessionIdRef.current = null;
    serverCachedEndRef.current = requestedStart;
    onError(null);
    onBufferingChange(true);

    let destroyed = false;
    let networkRetryCount = 0;
    let mediaRecoveryCount = 0;

    if (hlsRef.current) {
      try {
        hlsRef.current.stopLoad();
        hlsRef.current.detachMedia();
        hlsRef.current.destroy();
      } catch {}
      hlsRef.current = null;
    }

    const updateCachedFromHeader = (networkDetails: any) => {
      if (!networkDetails) return;
      const getHeader = (name: string): string | null => {
        if (typeof networkDetails.getResponseHeader === 'function') {
          return networkDetails.getResponseHeader(name);
        }
        if (networkDetails.headers && typeof networkDetails.headers.get === 'function') {
          return networkDetails.headers.get(name);
        }
        return null;
      };
      const sid = getHeader('X-Nebula-Session');
      if (sid) hlsSessionIdRef.current = sid;
      const cachedEndHeader = getHeader('X-Nebula-Cached-End');
      if (cachedEndHeader) {
        const parsedEnd = parseFloat(cachedEndHeader);
        if (!isNaN(parsedEnd) && parsedEnd > serverCachedEndRef.current) {
          serverCachedEndRef.current = parsedEnd;
          const totalDur = knownTotalDurationRef.current;
          if (totalDur > 0) {
            onServerCachedPercentChange(Math.min(100, Math.max(0, (parsedEnd / totalDur) * 100)));
          }
        }
      }
      // Server anchors the session at the true first keyframe (stream-copy
      // seeking lands on the keyframe at-or-before the requested time). Adopt
      // it as the client time base so progress, subtitles and resume points
      // stay frame-accurate. Adoption never re-runs this effect.
      const startHeader = getHeader('X-Nebula-Start-Time');
      if (startHeader) {
        const st = parseFloat(startHeader);
        if (!isNaN(st) && st >= 0 && Math.abs(st - requestedStart) <= 20) {
          onActualStartTimeRef.current(st);
        }
      }
    };

    if (Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        startPosition: 0,
        maxBufferLength: 300,
        maxMaxBufferLength: 600,
        maxBufferSize: 250 * 1000 * 1000,
        backBufferLength: 120,
        maxBufferHole: 0.5,
        nudgeOffset: 0.2,
        nudgeMaxRetry: 5,
        fragLoadingTimeOut: 30000,
        manifestLoadingTimeOut: 35000,
        levelLoadingTimeOut: 20000,
        fragLoadingMaxRetry: 4,
        levelLoadingMaxRetry: 6,
        manifestLoadingMaxRetry: 3,
      });

      hlsRef.current = hls;

      hls.on(Hls.Events.MANIFEST_LOADED, (_event, data) => {
        if (!destroyed) updateCachedFromHeader(data.networkDetails);
      });
      hls.on(Hls.Events.LEVEL_LOADED, (_event, data) => {
        if (!destroyed) updateCachedFromHeader(data.networkDetails);
      });
      hls.on(Hls.Events.FRAG_LOADED, (_event, data) => {
        if (!destroyed) updateCachedFromHeader(data.networkDetails);
      });

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (destroyed) return;
        if (isPlayingRef.current) {
          const p = v.play();
          if (p !== undefined) p.catch(() => {});
        }
      });

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (destroyed || !data.fatal) return;

        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          if (networkRetryCount < 3) {
            networkRetryCount++;
            setTimeout(() => {
              if (!destroyed && hlsRef.current === hls) hls.startLoad();
            }, 1000 * networkRetryCount);
            return;
          }
          onBufferingChange(false);
          onError({
            message: 'Network error while fetching HLS segments from Google Drive. Click Retry or open in VLC / MPV.',
          });
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          if (mediaRecoveryCount < 2) {
            mediaRecoveryCount++;
            hls.recoverMediaError();
            return;
          }
          onBufferingChange(false);
          onError({
            message: 'Media decode error: This codec may not be supported by your browser (e.g. 10-bit HEVC). Try switching audio tracks or open in VLC / MPV.',
          });
        } else {
          onBufferingChange(false);
          onError({
            message: 'Fatal streaming error. Please retry playback or open in VLC / MPV.',
          });
        }
      });

      hls.loadSource(hlsPlaylistUrl);
      hls.attachMedia(v);
    } else if (v.canPlayType('application/vnd.apple.mpegurl')) {
      v.src = hlsPlaylistUrl;
      v.load();
      if (isPlayingRef.current) {
        const p = v.play();
        if (p !== undefined) p.catch(() => {});
      }
    } else {
      v.src = fallbackStreamUrl;
      v.load();
      if (isPlayingRef.current) {
        const p = v.play();
        if (p !== undefined) p.catch(() => {});
      }
    }

    if (previousSessionId && previousSessionId !== hlsSessionIdRef.current) {
      const tokenQ = streamTokenRef.current ? `&token=${encodeURIComponent(streamTokenRef.current)}` : '';
      fetch(`/api/hls/stop?session=${encodeURIComponent(previousSessionId)}${tokenQ}`, {
        method: 'POST',
        keepalive: true,
      }).catch(() => {});
    }

    return () => {
      destroyed = true;
      if (hlsRef.current) {
        try {
          hlsRef.current.stopLoad();
          hlsRef.current.detachMedia();
          hlsRef.current.destroy();
        } catch {}
        hlsRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoId, selectedAudioIndex, streamSeekNonce, retryNonce]);

  // Periodic heartbeat driving the rolling 6-minute server window & auto-recovery
  useEffect(() => {
    const interval = setInterval(async () => {
      const sid = hlsSessionIdRef.current;
      const v = videoRef.current;
      if (!sid || !v) return;

      const absTime = resumeTime + v.currentTime;
      try {
        const tokenQ = streamTokenRef.current ? `&token=${encodeURIComponent(streamTokenRef.current)}` : '';
        const res = await fetch(
          `/api/hls/status?session=${encodeURIComponent(sid)}&currentTime=${encodeURIComponent(absTime.toFixed(1))}${tokenQ}`
        );

        if (res.status === 404) {
          if (Date.now() - lastRolloverAtRef.current > 5000) {
            lastRolloverAtRef.current = Date.now();
            const seekSec = Math.floor(absTime);
            pendingStreamSeekRef.current = true;
            seekTargetTimeRef.current = seekSec;
            serverCachedEndRef.current = seekSec;
            onRollover(seekSec);
          }
          return;
        }

        if (!res.ok) return;
        const data = await res.json();

        if (typeof data.cachedEnd === 'number' && data.cachedEnd > serverCachedEndRef.current) {
          serverCachedEndRef.current = data.cachedEnd;
          const totalDur = knownTotalDurationRef.current;
          if (totalDur > 0) {
            onServerCachedPercentChange(Math.min(100, Math.max(0, (data.cachedEnd / totalDur) * 100)));
          }
        }

        const bufferedAhead = typeof data.bufferedAhead === 'number' ? data.bufferedAhead : 0;
        if (!data.isComplete && hlsRef.current && bufferedAhead < 240) {
          try {
            let ramAhead = 0;
            for (let i = 0; i < v.buffered.length; i++) {
              if (v.buffered.start(i) <= v.currentTime + 0.5 && v.currentTime <= v.buffered.end(i) + 0.5) {
                ramAhead = v.buffered.end(i) - v.currentTime;
                break;
              }
            }
            if (ramAhead < 30 && data.cachedEnd > absTime + 2) {
              hlsRef.current.startLoad();
            }
          } catch {}
        }

        if (
          !data.isComplete &&
          data.error &&
          bufferedAhead <= 6 &&
          Date.now() - lastRolloverAtRef.current > 8000
        ) {
          lastRolloverAtRef.current = Date.now();
          const seekSec = Math.floor(absTime);
          pendingStreamSeekRef.current = true;
          seekTargetTimeRef.current = seekSec;
          serverCachedEndRef.current = seekSec;
          onRollover(seekSec);
        }
      } catch {}
    }, 3000);

    return () => clearInterval(interval);
  }, [resumeTime]);

  // Cleanly stop active server HLS worker when closing player or leaving page
  useEffect(() => {
    const stopActiveHls = () => {
      const sid = hlsSessionIdRef.current;
      if (!sid) return;
      hlsSessionIdRef.current = null;
      const tokenQ = streamTokenRef.current ? `&token=${encodeURIComponent(streamTokenRef.current)}` : '';
      const stopUrl = `/api/hls/stop?session=${encodeURIComponent(sid)}${tokenQ}`;
      if (typeof navigator !== 'undefined' && navigator.sendBeacon) {
        navigator.sendBeacon(stopUrl);
      } else {
        fetch(stopUrl, { method: 'POST', keepalive: true }).catch(() => {});
      }
    };
    window.addEventListener('beforeunload', stopActiveHls);
    return () => {
      window.removeEventListener('beforeunload', stopActiveHls);
      stopActiveHls();
    };
  }, []);

  return { hlsRef, hlsSessionIdRef };
}
