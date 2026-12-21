import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { GoogleDriveFile, AudioTrackInfo, SubtitleTrackInfo } from '../types';
import Loader from './Loader';
import { getWatchProgress, saveWatchProgress } from '../services/watchProgressService';
import { discordPresenceService } from '../services/discordPresenceService';
import { parseMediaTitle } from '../services/mediaTitleParser';
import {
  SubtitleCue,
  SUPPORTED_SUBTITLE_EXTENSIONS,
  convertSubtitleToVtt,
  parseWebVttCues,
  findActiveCueText,
} from '../services/subtitleParser';
import { useHlsPlayback } from '../hooks/useHlsPlayback';
import { PlayerIcons, formatTimestamp } from './player/PlayerIcons';
import PlayerTimeline from './player/PlayerTimeline';
import AudioMenu from './player/AudioMenu';
import SubtitleMenu from './player/SubtitleMenu';
import SpeedMenu from './player/SpeedMenu';
import SubtitleOverlay from './player/SubtitleOverlay';
import HotkeysModal from './player/HotkeysModal';
import PlayerErrorOverlay from './player/PlayerErrorOverlay';
import MobileCenterControls from './player/MobileCenterControls';

interface VideoPlayerProps {
  video: GoogleDriveFile;
  onClose: () => void;
  initialSeekTime?: number;
}

export type AspectRatioMode = 'fit' | 'crop' | 'stretch' | '21:9' | '16:9' | '4:3';

const ASPECT_MODES: { key: AspectRatioMode; label: string }[] = [
  { key: 'fit', label: 'Fit (Original)' },
  { key: 'crop', label: 'Crop (Zoom to Fill)' },
  { key: 'stretch', label: 'Stretch (Full)' },
  { key: '21:9', label: '21:9 (Cinemascope)' },
  { key: '16:9', label: '16:9 (Widescreen)' },
  { key: '4:3', label: '4:3 (Classic)' },
];

const VideoPlayer: React.FC<VideoPlayerProps> = ({ video, onClose, initialSeekTime }) => {
  const modalRef = useRef<HTMLDivElement>(null);
  const playerContainerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const controlsTimeoutRef = useRef<any>(null);
  const subtitleAbortRef = useRef<AbortController | null>(null);
  const customSubtitleUrlsRef = useRef<Set<string>>(new Set());

  const parsedMedia = useMemo(() => parseMediaTitle(video.name), [video.name]);
  const savedProgress = useMemo(() => getWatchProgress(video.id), [video.id]);
  const initialTime =
    typeof initialSeekTime === 'number' && initialSeekTime > 0
      ? Math.floor(initialSeekTime)
      : savedProgress && savedProgress.currentTime > 5 && savedProgress.progressPercent < 95
      ? Math.floor(savedProgress.currentTime)
      : 0;

  // Streaming & Playback States
  const [isPlaying, setIsPlaying] = useState<boolean>(true);
  const [currentTime, setCurrentTime] = useState<number>(initialTime);
  const [resumeTime, setResumeTime] = useState<number>(initialTime);
  const [showResumeToast, setShowResumeToast] = useState<boolean>(initialTime > 5);
  const [probedDuration, setProbedDuration] = useState<number>(0);
  const [isBuffering, setIsBuffering] = useState<boolean>(true);
  const [playbackError, setPlaybackError] = useState<{ message: string; code?: number } | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<boolean>(false);
  const [bufferedPercent, setBufferedPercent] = useState<number>(0);
  const [serverCachedPercent, setServerCachedPercent] = useState<number>(0);
  const [hlsRetryNonce, setHlsRetryNonce] = useState<number>(0);
  // Bumped whenever a seek must establish a brand-new server-side stream
  // session. resumeTime alone must NOT re-trigger the HLS engine because it
  // also changes when the client adopts the server's true start anchor.
  const [streamSeekNonce, setStreamSeekNonce] = useState<number>(0);

  const serverCachedEndRef = useRef<number>(initialTime);
  const knownTotalDurationRef = useRef<number>(0);
  const pendingSeekAtRef = useRef<number>(0);
  const isLocalSeekRef = useRef<boolean>(false);
  const isPlayingRef = useRef<boolean>(true);

  // Volume & UI States
  const [volume, setVolume] = useState<number>(1);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [showVolumeSlider, setShowVolumeSlider] = useState<boolean>(false);
  const [splashIcon, setSplashIcon] = useState<'play' | 'pause' | null>(null);
  const [aspectRatio, setAspectRatio] = useState<AspectRatioMode>('fit');
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [showAspectToast, setShowAspectToast] = useState<string | null>(null);
  const [isControlsVisible, setIsControlsVisible] = useState<boolean>(true);
  const [showHotkeysModal, setShowHotkeysModal] = useState<boolean>(false);
  const [activeMenu, setActiveMenu] = useState<'audio' | 'subtitles' | 'speed' | null>(null);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1);
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [hoverPosition, setHoverPosition] = useState<number>(0);

  // Tracks & Subtitles
  const [audioTracks, setAudioTracks] = useState<AudioTrackInfo[]>([]);
  const [subtitleTracks, setSubtitleTracks] = useState<SubtitleTrackInfo[]>([]);
  const [selectedAudioIndex, setSelectedAudioIndex] = useState<string>(savedProgress?.audioIndex || '0');
  const [selectedSubtitleId, setSelectedSubtitleId] = useState<string>(savedProgress?.subtitleId || 'off');
  const [isProbingTracks, setIsProbingTracks] = useState<boolean>(true);
  const [subtitleSize, setSubtitleSize] = useState<'normal' | 'large'>('normal');
  const [subtitleOffset, setSubtitleOffset] = useState<number>(0);
  const [subtitleCues, setSubtitleCues] = useState<SubtitleCue[]>([]);
  const [activeCueText, setActiveCueText] = useState<string | null>(null);

  const lastSavedTimeRef = useRef<number>(initialTime);
  const isSeekingRef = useRef<boolean>(false);
  const seekTargetTimeRef = useRef<number>(initialTime);
  const pendingStreamSeekRef = useRef<boolean>(false);
  const subtitleRequestIdRef = useRef<number>(0);
  const touchStartPosRef = useRef<{ x: number; y: number } | null>(null);
  const lastTouchTimeRef = useRef<number>(0);

  // Reactive token state synchronized with silent background refreshes
  const [currentToken, setCurrentToken] = useState<string>(() => {
    return (
      window.gapi?.client?.getToken?.()?.access_token ||
      (() => {
        try {
          const stored = localStorage.getItem('gdrive_oauth_token');
          if (stored) {
            const parsed = JSON.parse(stored);
            if (parsed.access_token) return parsed.access_token;
          }
        } catch {}
        const match = document.cookie.match(/gdrive_token=([^;]+)/);
        return match ? decodeURIComponent(match[1]) : '';
      })()
    );
  });

  useEffect(() => {
    const handleTokenRefreshed = (e: any) => {
      if (e.detail && typeof e.detail === 'string') {
        setCurrentToken(e.detail);
      }
    };
    window.addEventListener('nebula:token_refreshed', handleTokenRefreshed);
    return () => window.removeEventListener('nebula:token_refreshed', handleTokenRefreshed);
  }, []);

  const token = currentToken;
  const tokenRef = useRef(token);
  useEffect(() => {
    tokenRef.current = currentToken;
  }, [currentToken]);

  const streamTokenRef = useRef(token);
  if (!streamTokenRef.current && token) {
    streamTokenRef.current = token;
  }

  const knownTotalDuration =
    probedDuration > 0
      ? probedDuration
      : video.videoMediaMetadata?.durationMillis
      ? parseInt(video.videoMediaMetadata.durationMillis, 10) / 1000
      : 0;

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    knownTotalDurationRef.current = knownTotalDuration;
  }, [knownTotalDuration]);

  const currentStreamUrl = `/api/stream?fileId=${video.id}&token=${encodeURIComponent(streamTokenRef.current || token)}&audioIndex=${selectedAudioIndex}&startTime=${resumeTime}`;
  const hlsPlaylistUrl = `/api/hls/playlist.m3u8?fileId=${video.id}&audioIndex=${selectedAudioIndex}&startTime=${resumeTime}&token=${encodeURIComponent(streamTokenRef.current || token)}`;
  const absoluteStreamUrl = typeof window !== 'undefined' ? `${window.location.origin}${currentStreamUrl}` : currentStreamUrl;

  const handleHlsRollover = useCallback((seekSec: number) => {
    setResumeTime(seekSec);
    setCurrentTime(seekSec);
    setStreamSeekNonce((prev) => prev + 1);
  }, []);

  // Adopt the server-reported true content anchor (X-Nebula-Start-Time).
  // Stream-copy seeking snaps to the keyframe at-or-before the requested time,
  // so the session's real start can be up to one GOP earlier than requested.
  // Adoption only shifts the client time base — it never re-creates the engine.
  const handleActualStartTime = useCallback((t: number) => {
    setResumeTime((prev) => {
      if (!Number.isFinite(t) || t < 0) return prev;
      const rounded = Math.round(t * 100) / 100;
      if (Math.abs(rounded - prev) <= 0.75) return prev;
      return rounded;
    });
  }, []);

  const { hlsRef } = useHlsPlayback({
    videoRef,
    videoId: video.id,
    selectedAudioIndex,
    streamSeekNonce,
    retryNonce: hlsRetryNonce,
    resumeTime,
    hlsPlaylistUrl,
    fallbackStreamUrl: currentStreamUrl,
    knownTotalDurationRef,
    isPlayingRef,
    pendingStreamSeekRef,
    seekTargetTimeRef,
    serverCachedEndRef,
    onBufferingChange: setIsBuffering,
    onError: setPlaybackError,
    onServerCachedPercentChange: setServerCachedPercent,
    onRollover: handleHlsRollover,
    onActualStartTime: handleActualStartTime,
  });

  // Auto-dismiss resume toast
  useEffect(() => {
    if (!showResumeToast) return;
    const t = setTimeout(() => setShowResumeToast(false), 4500);
    return () => clearTimeout(t);
  }, [showResumeToast]);

  const syncSubtitleCue = useCallback(
    (overrideTime?: number) => {
      if (selectedSubtitleId === 'off' || subtitleCues.length === 0) {
        setActiveCueText(null);
        return;
      }
      const player = videoRef.current;
      const time =
        typeof overrideTime === 'number' && Number.isFinite(overrideTime)
          ? overrideTime
          : isSeekingRef.current
          ? seekTargetTimeRef.current
          : resumeTime + (player?.currentTime ?? 0);

      const text = findActiveCueText(subtitleCues, time - subtitleOffset);
      setActiveCueText((prev) => (prev === text ? prev : text));
    },
    [selectedSubtitleId, subtitleCues, resumeTime, subtitleOffset]
  );

  useEffect(() => {
    syncSubtitleCue();
  }, [subtitleCues, syncSubtitleCue]);

  const persistCurrentProgress = useCallback(
    (timeToSave?: number) => {
      const time =
        typeof timeToSave === 'number'
          ? timeToSave
          : videoRef.current
          ? resumeTime + videoRef.current.currentTime
          : currentTime;
      if (isNaN(time) || time < 3) return;

      saveWatchProgress(video, time, knownTotalDuration, {
        audioIndex: selectedAudioIndex,
        subtitleId: selectedSubtitleId,
      });
      lastSavedTimeRef.current = time;
      try {
        sessionStorage.setItem('nebula_active_video', JSON.stringify({ video, resumeTime: time }));
      } catch {}
    },
    [video, knownTotalDuration, selectedAudioIndex, selectedSubtitleId, currentTime, resumeTime]
  );

  // Probe audio tracks, subtitle tracks, and total duration
  useEffect(() => {
    let isCancelled = false;
    const probeTracks = async () => {
      setIsProbingTracks(true);
      try {
        const authToken = tokenRef.current || token;
        const res = await fetch(`/api/tracks?fileId=${video.id}&token=${encodeURIComponent(authToken)}`);
        if (!res.ok) throw new Error('Failed to probe media streams');
        const data = await res.json();
        if (!isCancelled) {
          if (Array.isArray(data.audioTracks)) setAudioTracks(data.audioTracks);
          if (Array.isArray(data.subtitleTracks)) {
            setSubtitleTracks(data.subtitleTracks);
            setSelectedSubtitleId((prev) => {
              if (prev === 'off') {
                const eng = data.subtitleTracks.find(
                  (s: SubtitleTrackInfo) =>
                    !s.isBitmap && (s.language === 'eng' || s.label.toLowerCase().includes('eng'))
                );
                return eng ? eng.id.toString() : 'off';
              }
              return prev;
            });
          }
          if (data.duration && data.duration > 0) setProbedDuration(data.duration);
        }
      } catch (err) {
        console.warn('Track probing warning:', err);
      } finally {
        if (!isCancelled) setIsProbingTracks(false);
      }
    };
    probeTracks();
    return () => {
      isCancelled = true;
    };
  }, [video.id]);

  // Progressive WebVTT subtitle loader (publishes complete cue blocks only)
  useEffect(() => {
    subtitleAbortRef.current?.abort();
    const requestId = ++subtitleRequestIdRef.current;

    if (selectedSubtitleId === 'off') {
      setSubtitleCues([]);
      setActiveCueText(null);
      return;
    }

    const controller = new AbortController();
    subtitleAbortRef.current = controller;
    const isCurrentRequest = () =>
      subtitleRequestIdRef.current === requestId &&
      subtitleAbortRef.current === controller &&
      !controller.signal.aborted;

    const matched = subtitleTracks.find((s) => s.id.toString() === selectedSubtitleId);
    if (!matched) {
      setSubtitleCues([]);
      setActiveCueText(null);
      return () => controller.abort();
    }

    const publishCompleteCues = (vttText: string, isFinal = false, previousText = '') => {
      const normalized = vttText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      const boundary = normalized.lastIndexOf('\n\n');
      const completeLength = isFinal ? normalized.length : boundary >= 0 ? boundary + 2 : 0;
      const completeText = normalized.slice(0, completeLength);
      if (completeText === previousText || (!isFinal && completeLength === 0)) {
        return { publishedText: previousText, cueCount: -1 };
      }
      const cues = parseWebVttCues(completeText);
      if (cues.length > 0) setSubtitleCues(cues);
      return { publishedText: completeText, cueCount: cues.length };
    };

    const loadSubtitles = async () => {
      setSubtitleCues([]);
      setActiveCueText(null);

      try {
        const isCustom = matched.isCustom && !!matched.blobUrl;
        const authToken = tokenRef.current || token;
        const subUrl = `/api/subtitles?fileId=${video.id}&streamIndex=${matched.streamIndex}&token=${encodeURIComponent(authToken)}${matched.isBitmap ? '&isBitmap=true' : ''}`;
        const res = await fetch(isCustom ? matched.blobUrl! : subUrl, { signal: controller.signal });
        if (!res.ok) throw new Error(`Subtitle HTTP error: ${res.status}`);

        if (isCustom || !res.body) {
          const vttText = await res.text();
          if (!isCurrentRequest()) return;
          const cues = parseWebVttCues(vttText);
          if (cues.length === 0 && !matched.isBitmap) {
            throw new Error('Subtitle response contained no valid WebVTT cues');
          }
          setSubtitleCues(cues);
          return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let receivedText = '';
        let publishedText = '';
        let finalCueCount = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (value) receivedText += decoder.decode(value, { stream: !done });
          if (done) receivedText += decoder.decode();
          if (!isCurrentRequest()) {
            await reader.cancel().catch(() => {});
            return;
          }
          const result = publishCompleteCues(receivedText, done, publishedText);
          if (result.cueCount >= 0) {
            publishedText = result.publishedText;
            finalCueCount = result.cueCount;
          }
          if (done) break;
        }

        if (finalCueCount === 0 && !matched.isBitmap) {
          throw new Error('Subtitle response contained no valid WebVTT cues');
        }
      } catch (err: any) {
        if (err?.name !== 'AbortError' && isCurrentRequest()) {
          console.error('[Subtitle load error]', err);
          setSubtitleCues([]);
          setActiveCueText(null);
        }
      }
    };

    void loadSubtitles();
    return () => controller.abort();
  }, [selectedSubtitleId, subtitleTracks, video.id]);

  // Hardware-clocked subtitle presentation engine (requestVideoFrameCallback + heartbeat)
  useEffect(() => {
    if (subtitleCues.length === 0 || selectedSubtitleId === 'off') {
      setActiveCueText(null);
      return;
    }
    const player = videoRef.current;
    if (!player) return;

    syncSubtitleCue();

    type FrameCallbackVideo = HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: (_now: number, meta: { mediaTime: number }) => void) => number;
      cancelVideoFrameCallback?: (handle: number) => void;
    };
    const framePlayer = player as FrameCallbackVideo;
    let frameHandle: number | undefined;

    const onFrame = (_now: number, metadata: { mediaTime: number }) => {
      if (!isSeekingRef.current) {
        syncSubtitleCue(resumeTime + metadata.mediaTime);
      }
      frameHandle = framePlayer.requestVideoFrameCallback?.(onFrame);
    };

    if (framePlayer.requestVideoFrameCallback) {
      frameHandle = framePlayer.requestVideoFrameCallback(onFrame);
    }

    const onSeeking = () => {
      if (pendingStreamSeekRef.current) {
        syncSubtitleCue(seekTargetTimeRef.current);
        return;
      }
      isSeekingRef.current = true;
      const absTime = resumeTime + player.currentTime;
      seekTargetTimeRef.current = absTime;
      syncSubtitleCue(absTime);
    };

    const onSeeked = () => {
      if (pendingStreamSeekRef.current) {
        syncSubtitleCue(seekTargetTimeRef.current);
        return;
      }
      const absTime = resumeTime + player.currentTime;
      seekTargetTimeRef.current = absTime;
      isSeekingRef.current = false;
      syncSubtitleCue(absTime);
    };

    const onSyncEvent = () => syncSubtitleCue();
    const ticker = window.setInterval(() => syncSubtitleCue(), 100);

    player.addEventListener('seeking', onSeeking);
    player.addEventListener('seeked', onSeeked);
    player.addEventListener('loadeddata', onSyncEvent);
    player.addEventListener('canplay', onSyncEvent);

    return () => {
      if (frameHandle !== undefined) framePlayer.cancelVideoFrameCallback?.(frameHandle);
      window.clearInterval(ticker);
      player.removeEventListener('seeking', onSeeking);
      player.removeEventListener('seeked', onSeeked);
      player.removeEventListener('loadeddata', onSyncEvent);
      player.removeEventListener('canplay', onSyncEvent);
    };
  }, [subtitleCues, selectedSubtitleId, resumeTime, syncSubtitleCue]);

  // Fullscreen & aspect ratio helpers
  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
      setIsControlsVisible(true);
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (!document.fullscreenElement) {
      playerContainerRef.current?.requestFullscreen().catch(() => {
        videoRef.current?.requestFullscreen().catch(() => {});
      });
    } else {
      document.exitFullscreen().catch(() => {});
    }
  }, []);

  const cycleAspectRatio = useCallback(() => {
    setAspectRatio((prev) => {
      const idx = ASPECT_MODES.findIndex((m) => m.key === prev);
      const nextMode = ASPECT_MODES[(idx + 1) % ASPECT_MODES.length];
      setShowAspectToast(nextMode.label);
      return nextMode.key;
    });
  }, []);

  useEffect(() => {
    if (!showAspectToast) return;
    const timer = setTimeout(() => setShowAspectToast(null), 1800);
    return () => clearTimeout(timer);
  }, [showAspectToast]);

  const resetControlsTimer = useCallback(
    (forceVisible = true) => {
      if (forceVisible) setIsControlsVisible(true);
      if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
      if (isPlaying && !activeMenu) {
        controlsTimeoutRef.current = setTimeout(() => setIsControlsVisible(false), 3200);
      }
    },
    [isPlaying, activeMenu]
  );

  useEffect(() => {
    if (activeMenu) {
      setIsControlsVisible(true);
      if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
    }
  }, [activeMenu]);

  useEffect(() => {
    if (isPlaying) {
      resetControlsTimer(false);
    } else {
      setIsControlsVisible(true);
      if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
    }
    return () => {
      if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
    };
  }, [isPlaying, resetControlsTimer]);

  const triggerSplash = (type: 'play' | 'pause') => {
    setSplashIcon(type);
    setTimeout(() => setSplashIcon(null), 500);
  };

  const togglePlay = useCallback(() => {
    if (!videoRef.current) return;
    if (videoRef.current.paused) {
      const playPromise = videoRef.current.play();
      if (playPromise && typeof playPromise.catch === 'function') playPromise.catch(() => {});
      triggerSplash('play');
    } else {
      videoRef.current.pause();
      triggerSplash('pause');
    }
  }, []);

  const handleSpeedChange = (speed: number) => {
    setPlaybackSpeed(speed);
    if (videoRef.current) videoRef.current.playbackRate = speed;
    setActiveMenu(null);
    resetControlsTimer(true);
  };

  const handleScreenTap = useCallback(
    (source: 'touch' | 'click') => {
      if (activeMenu) {
        setActiveMenu(null);
        return;
      }
      const now = Date.now();
      if (source === 'touch') {
        lastTouchTimeRef.current = now;
      } else if (now - lastTouchTimeRef.current < 450) {
        return;
      }

      const isTouch =
        typeof window !== 'undefined' &&
        ('ontouchstart' in window || navigator.maxTouchPoints > 0 || window.innerWidth < 768);

      if (isTouch) {
        if (!isControlsVisible) {
          resetControlsTimer(true);
        } else {
          setIsControlsVisible(false);
          if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
        }
      } else {
        togglePlay();
        resetControlsTimer(true);
      }
    },
    [isControlsVisible, resetControlsTimer, togglePlay, activeMenu]
  );

  const handleCanvasTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 1) {
      touchStartPosRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    }
  };

  const handleCanvasTouchEnd = (e: React.TouchEvent) => {
    if (!touchStartPosRef.current) return;
    const touch = e.changedTouches[0];
    if (touch) {
      const dx = Math.abs(touch.clientX - touchStartPosRef.current.x);
      const dy = Math.abs(touch.clientY - touchStartPosRef.current.y);
      if (dx < 15 && dy < 15) handleScreenTap('touch');
    }
    touchStartPosRef.current = null;
  };

  // Unified 3-tier seek handler: RAM buffer -> HLS seekable playlist -> new rolling session
  const seekTo = useCallback(
    (targetSeconds: number) => {
      const totalDur = knownTotalDurationRef.current;
      const clamped = Math.max(0, Math.min(totalDur > 0 ? totalDur : Infinity, targetSeconds));
      persistCurrentProgress(clamped);

      seekTargetTimeRef.current = clamped;
      pendingSeekAtRef.current = Date.now();
      setCurrentTime(clamped);

      if (subtitleCues.length > 0 && selectedSubtitleId !== 'off') {
        setActiveCueText(findActiveCueText(subtitleCues, clamped - subtitleOffset));
      }

      const v = videoRef.current;
      const targetRelative = clamped - resumeTime;

      let isWithinRamBuffer = false;
      if (v && v.buffered.length > 0 && targetRelative >= 0) {
        for (let i = 0; i < v.buffered.length; i++) {
          if (targetRelative >= v.buffered.start(i) - 0.25 && targetRelative <= v.buffered.end(i) - 0.1) {
            isWithinRamBuffer = true;
            break;
          }
        }
      }

      let isWithinSeekable = false;
      if (!isWithinRamBuffer && v && v.seekable && v.seekable.length > 0 && targetRelative >= 0) {
        for (let i = 0; i < v.seekable.length; i++) {
          if (targetRelative >= v.seekable.start(i) - 0.1 && targetRelative <= v.seekable.end(i) - 0.25) {
            isWithinSeekable = true;
            break;
          }
        }
      }

      if ((isWithinRamBuffer || isWithinSeekable) && v) {
        pendingStreamSeekRef.current = false;
        isSeekingRef.current = true;
        isLocalSeekRef.current = true;
        if (!isWithinRamBuffer && hlsRef.current) {
          try {
            hlsRef.current.startLoad(targetRelative);
          } catch {}
        }
        v.currentTime = Math.max(0, targetRelative);
        if (!isWithinRamBuffer) setIsBuffering(true);
      } else {
        pendingStreamSeekRef.current = true;
        isSeekingRef.current = true;
        isLocalSeekRef.current = false;
        const seekSec = Math.floor(clamped);
        seekTargetTimeRef.current = seekSec;
        serverCachedEndRef.current = seekSec;
        setBufferedPercent(0);
        setServerCachedPercent(0);
        setResumeTime(seekSec);
        setCurrentTime(seekSec);
        setStreamSeekNonce((prev) => prev + 1);
        setIsBuffering(true);
      }

      discordPresenceService.updatePlayback({
        fileName: video.name,
        currentTime: clamped,
        duration: totalDur,
        isPlaying: isPlayingRef.current,
      });
    },
    [resumeTime, persistCurrentProgress, video.name, subtitleCues, selectedSubtitleId, subtitleOffset, hlsRef]
  );

  const skipBy = useCallback(
    (deltaSeconds: number) => {
      const now = Date.now();
      const hasRecentSeek = now - pendingSeekAtRef.current < 1500;
      const v = videoRef.current;
      const liveBase = hasRecentSeek
        ? seekTargetTimeRef.current
        : v
        ? resumeTime + v.currentTime
        : currentTime;
      const totalDur = knownTotalDurationRef.current;
      const maxTarget = totalDur > 1 ? totalDur - 0.5 : Infinity;
      seekTo(Math.max(0, Math.min(maxTarget, liveBase + deltaSeconds)));
    },
    [resumeTime, currentTime, seekTo]
  );

  // The invisible range input covers the scrubber bar, so pointer events bubble
  // up from it to the timeline wrapper — measure against that wrapper directly.
  const handleScrubberMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (knownTotalDuration <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setHoverPosition(pos * 100);
    setHoverTime(pos * knownTotalDuration);
  };

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (activeMenu) return setActiveMenu(null);
        if (showHotkeysModal) return setShowHotkeysModal(false);
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        else onClose();
        return;
      }

      const activeEl = document.activeElement as HTMLElement | null;
      const activeTag = activeEl?.tagName.toLowerCase();
      if (activeTag === 'input' || activeTag === 'textarea' || activeTag === 'select') {
        // Range sliders (scrubber / volume) must not swallow player hotkeys —
        // blur them so Space and the arrow keys keep controlling playback.
        if ((activeEl as HTMLInputElement)?.type !== 'range') return;
        activeEl?.blur();
      }
      const v = videoRef.current;
      if (!v) return;

      if (event.code === 'Space') {
        event.preventDefault();
        togglePlay();
      } else if (event.key === 'f' || event.key === 'F') {
        event.preventDefault();
        toggleFullscreen();
      } else if (['c', 'C', 'a', 'A'].includes(event.key)) {
        event.preventDefault();
        cycleAspectRatio();
      } else if (event.key === 'm' || event.key === 'M') {
        event.preventDefault();
        setIsMuted((prev) => !prev);
        v.muted = !v.muted;
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        skipBy(-10);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        skipBy(10);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        const newVol = Math.min(1, volume + 0.1);
        setVolume(newVol);
        v.volume = newVol;
        if (newVol > 0 && isMuted) {
          setIsMuted(false);
          v.muted = false;
        }
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        const newVol = Math.max(0, volume - 0.1);
        setVolume(newVol);
        v.volume = newVol;
      } else if (event.key === '?') {
        event.preventDefault();
        setShowHotkeysModal((prev) => !prev);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose, toggleFullscreen, cycleAspectRatio, skipBy, togglePlay, volume, isMuted, showHotkeysModal, activeMenu]);

  const handleAudioTrackChange = (newAudioIdxStr: string) => {
    resetControlsTimer(true);
    if (newAudioIdxStr === selectedAudioIndex) return;
    const seekSec = Math.floor(currentTime);
    seekTargetTimeRef.current = seekSec;
    pendingSeekAtRef.current = Date.now();
    pendingStreamSeekRef.current = true;
    isLocalSeekRef.current = false;
    serverCachedEndRef.current = seekSec;
    setBufferedPercent(0);
    setServerCachedPercent(0);
    setResumeTime(seekSec);
    setCurrentTime(seekSec);
    setSelectedAudioIndex(newAudioIdxStr);
    setIsBuffering(true);
    setPlaybackError(null);
  };

  const handleSubtitleChange = (subIdStr: string) => {
    resetControlsTimer(true);
    setActiveCueText(null);
    setSubtitleCues([]);
    setSelectedSubtitleId(subIdStr);
  };

  const handleLocalSubtitleUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result as string;
      if (!content) return;
      const extension = file.name.split('.').pop()?.toLowerCase() || '';
      if (!SUPPORTED_SUBTITLE_EXTENSIONS.includes(extension)) {
        window.alert('This subtitle format is not supported yet. Supported text formats: SRT, VTT, ASS, SSA, SBV, MicroDVD SUB, LRC, TTML, DFXP, and XML-based timed text.');
        return;
      }
      const vttContent = convertSubtitleToVtt(file.name, content);
      if (!/^WEBVTT(?:\s|$)/.test(vttContent.trimStart()) || !vttContent.includes('-->')) {
        window.alert('Could not find valid timed subtitle cues in this file. Bitmap subtitles such as IDX/SUB, SUP, and PGS need OCR conversion first.');
        return;
      }
      const blobUrl = URL.createObjectURL(new Blob([vttContent], { type: 'text/vtt' }));
      customSubtitleUrlsRef.current.add(blobUrl);
      const newTrack: SubtitleTrackInfo = {
        id: Date.now(),
        streamIndex: -1,
        codec: 'WebVTT',
        language: 'custom',
        label: 'File: ' + file.name,
        isCustom: true,
        blobUrl,
      };
      setSubtitleTracks((prev) => [...prev, newTrack]);
      setSelectedSubtitleId(newTrack.id.toString());
    };
    reader.onerror = () => window.alert('Could not read this subtitle file.');
    reader.readAsText(file);
    e.target.value = '';
  };

  const updateBuffered = useCallback(() => {
    const v = videoRef.current;
    if (!v || knownTotalDuration <= 0) return;
    const b = v.buffered;
    if (b.length > 0) {
      const ct = v.currentTime;
      for (let i = 0; i < b.length; i++) {
        if (b.start(i) <= ct + 0.5 && ct <= b.end(i) + 0.5) {
          setBufferedPercent(Math.min(100, Math.max(0, ((resumeTime + b.end(i)) / knownTotalDuration) * 100)));
          return;
        }
      }
      setBufferedPercent(Math.min(100, Math.max(0, ((resumeTime + b.end(b.length - 1)) / knownTotalDuration) * 100)));
    }
  }, [knownTotalDuration, resumeTime]);

  const handleLoadStart = () => {
    setIsBuffering(true);
    setPlaybackError(null);
  };

  const handleCanPlay = () => {
    setIsBuffering(false);
    if (videoRef.current && videoRef.current.playbackRate !== playbackSpeed) {
      videoRef.current.playbackRate = playbackSpeed;
    }
    syncSubtitleCue();
  };

  const handleWaiting = () => {
    if (!isLocalSeekRef.current) setIsBuffering(true);
  };

  const handleSeeking = () => {
    if (!pendingStreamSeekRef.current) isSeekingRef.current = true;
  };

  const handleSeeked = () => {
    isSeekingRef.current = false;
    isLocalSeekRef.current = false;
    if (!pendingStreamSeekRef.current && videoRef.current) {
      const absTime = resumeTime + videoRef.current.currentTime;
      seekTargetTimeRef.current = absTime;
      pendingSeekAtRef.current = 0;
      setCurrentTime(absTime);
      setIsBuffering(false);
      syncSubtitleCue(absTime);
    }
  };

  const handlePlaying = () => {
    setIsBuffering(false);
    setIsPlaying(true);
    isLocalSeekRef.current = false;
    if (videoRef.current && videoRef.current.playbackRate !== playbackSpeed) {
      videoRef.current.playbackRate = playbackSpeed;
    }
    if (pendingStreamSeekRef.current) {
      pendingStreamSeekRef.current = false;
      isSeekingRef.current = false;
      pendingSeekAtRef.current = 0;
      const absTime = resumeTime + (videoRef.current?.currentTime || 0);
      seekTargetTimeRef.current = absTime;
      setCurrentTime(absTime);
      syncSubtitleCue(absTime);
    } else {
      syncSubtitleCue();
    }
    resetControlsTimer(false);
    discordPresenceService.updatePlayback({
      fileName: video.name,
      currentTime: resumeTime + (videoRef.current?.currentTime || 0),
      duration: knownTotalDuration,
      isPlaying: true,
    });
  };

  const handlePause = () => {
    setIsPlaying(false);
    if (videoRef.current) {
      const absTime = resumeTime + videoRef.current.currentTime;
      persistCurrentProgress(absTime);
      discordPresenceService.updatePlayback({
        fileName: video.name,
        currentTime: absTime,
        duration: knownTotalDuration,
        isPlaying: false,
      });
    }
  };

  const handleTimeUpdate = () => {
    if (!videoRef.current) return;
    const absTime = resumeTime + videoRef.current.currentTime;
    updateBuffered();

    const seekInFlight =
      pendingStreamSeekRef.current ||
      isSeekingRef.current ||
      (Date.now() - pendingSeekAtRef.current < 800 && Math.abs(absTime - seekTargetTimeRef.current) > 2);
    if (seekInFlight) return;

    setCurrentTime(absTime);
    syncSubtitleCue(absTime);
    if (Math.abs(absTime - lastSavedTimeRef.current) >= 4) {
      persistCurrentProgress(absTime);
    }
  };

  useEffect(() => {
    const handleBeforeUnload = () => {
      if (videoRef.current) persistCurrentProgress(resumeTime + videoRef.current.currentTime);
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      if (videoRef.current) persistCurrentProgress(resumeTime + videoRef.current.currentTime);
    };
  }, [persistCurrentProgress, resumeTime]);

  useEffect(() => {
    return () => {
      discordPresenceService.clearPlayback();
      for (const url of customSubtitleUrlsRef.current) {
        try {
          URL.revokeObjectURL(url);
        } catch {}
      }
      customSubtitleUrlsRef.current.clear();
    };
  }, []);

  const handleError = () => {
    setIsBuffering(false);
    const mediaError = videoRef.current?.error;
    let detail = 'An unknown error occurred while streaming the video.';
    if (mediaError) {
      switch (mediaError.code) {
        case 1: detail = 'Video playback aborted.'; break;
        case 2: detail = 'Network error: Failed to stream bytes from Google Drive.'; break;
        case 3: detail = 'Decode error: The video codec could not be decoded by the browser.'; break;
        case 4: detail = 'Format not supported: Your browser could not natively decode this audio/video codec (e.g. 10-bit HEVC / DTS). Switch audio tracks below to remux into 320k AAC or stream via VLC/MPV.'; break;
        default: detail = mediaError.message || 'Media stream error.';
      }
    }
    setPlaybackError({ message: detail, code: mediaError?.code });
  };

  // navigator.clipboard only exists in secure contexts (https / localhost).
  // LAN streaming over plain http needs the textarea fallback below.
  const copyTextToClipboard = async (text: string): Promise<boolean> => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {}
    }
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(textarea);
      return ok;
    } catch {
      return false;
    }
  };

  const handleCopyLink = () => {
    void copyTextToClipboard(absoluteStreamUrl).then((ok) => {
      if (ok) {
        setCopiedUrl(true);
        setTimeout(() => setCopiedUrl(false), 2200);
      }
    });
  };

  const getVideoStyle = (): React.CSSProperties => {
    switch (aspectRatio) {
      case 'crop': return { width: '100%', height: '100%', objectFit: 'cover' };
      case 'stretch': return { width: '100%', height: '100%', objectFit: 'fill' };
      case '21:9': return { width: '100%', height: '100%', aspectRatio: '21 / 9', objectFit: 'fill', margin: 'auto' };
      case '16:9': return { width: '100%', height: '100%', aspectRatio: '16 / 9', objectFit: 'fill', margin: 'auto' };
      case '4:3': return { width: '100%', height: '100%', aspectRatio: '4 / 3', objectFit: 'fill', margin: 'auto' };
      default: return { width: '100%', height: '100%', objectFit: 'contain' };
    }
  };

  const currentAudioTrack = useMemo(
    () => audioTracks.find((t) => t.id.toString() === selectedAudioIndex),
    [audioTracks, selectedAudioIndex]
  );
  const currentSubTrack = useMemo(
    () => subtitleTracks.find((s) => s.id.toString() === selectedSubtitleId),
    [subtitleTracks, selectedSubtitleId]
  );
  const audioButtonLabel = useMemo(() => {
    if (isProbingTracks && audioTracks.length === 0) return 'Detecting...';
    if (!currentAudioTrack) return 'Audio';
    return currentAudioTrack.label.length > 14 ? currentAudioTrack.label.slice(0, 14) + '...' : currentAudioTrack.label;
  }, [isProbingTracks, audioTracks.length, currentAudioTrack]);
  const subtitleButtonLabel = useMemo(() => {
    if (selectedSubtitleId === 'off') return 'Subtitles';
    if (!currentSubTrack) return 'CC On';
    return currentSubTrack.label.length > 14 ? currentSubTrack.label.slice(0, 14) + '...' : currentSubTrack.label;
  }, [selectedSubtitleId, currentSubTrack]);

  const progressPercent = knownTotalDuration > 0 ? (currentTime / knownTotalDuration) * 100 : 0;

  return (
    <div
      ref={modalRef}
      onClick={(e) => {
        if (modalRef.current && e.target === modalRef.current && !document.fullscreenElement) onClose();
      }}
      onContextMenu={(e) => e.preventDefault()}
      className={`fixed inset-0 bg-black/95 backdrop-blur-2xl flex items-center justify-center z-50 animate-pop-in ${
        isFullscreen ? 'p-0' : 'p-0 sm:p-4'
      }`}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".srt,.vtt,.ass,.ssa,.sbv,.sub,.lrc,.ttml,.dfxp,.xml"
        onChange={(e) => {
          handleLocalSubtitleUpload(e);
          setActiveMenu(null);
        }}
        className="hidden"
      />

      <div
        ref={playerContainerRef}
        onMouseMove={() => resetControlsTimer(true)}
        onMouseLeave={() => {
          if (isPlaying && !activeMenu) setIsControlsVisible(false);
        }}
        className={`relative flex flex-col bg-[#050608] transition-all duration-300 select-none overflow-hidden ${
          isFullscreen
            ? 'w-screen h-screen rounded-none border-0'
            : 'w-full h-full sm:h-auto sm:max-w-5xl rounded-none sm:rounded-3xl border-0 sm:border border-white/[0.08] shadow-[0_25px_70px_rgba(0,0,0,0.95)]'
        }`}
      >
        <div className="absolute top-0 left-1/2 -translate-x-1/2 w-96 h-28 bg-indigo-500/10 blur-3xl pointer-events-none rounded-full" />

        {/* Top Header Bar */}
        <div
          onClick={(e) => {
            e.stopPropagation();
            if (activeMenu) setActiveMenu(null);
            resetControlsTimer(true);
          }}
          className={`absolute top-0 left-0 right-0 z-30 px-3 sm:px-6 py-3 sm:py-4 flex items-center justify-between bg-gradient-to-b from-black/90 via-black/50 to-transparent transition-opacity duration-300 ${
            isControlsVisible ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
          }`}
        >
          <div className="flex items-center space-x-2.5 sm:space-x-3.5 overflow-hidden mr-2 sm:mr-4 min-w-0">
            <button
              onClick={onClose}
              className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-gray-300 hover:text-white flex items-center justify-center transition-all shrink-0 active:scale-95 shadow-sm"
              title="Back to Library (Esc)"
            >
              <PlayerIcons.Back className="w-4 h-4" />
            </button>

            <div className="min-w-0">
              <h2 className="text-xs sm:text-sm font-semibold text-white tracking-tight truncate drop-shadow max-w-[180px] sm:max-w-md" title={video.name}>
                {parsedMedia.cleanTitle}
              </h2>
              <div className="flex items-center space-x-1.5 sm:space-x-2 text-[10px] text-gray-400 mt-0.5 font-mono">
                {parsedMedia.isEpisode ? (
                  <span className="text-cyan-400 font-semibold shrink-0">{parsedMedia.displayState}</span>
                ) : parsedMedia.year ? (
                  <span className="text-gray-400 shrink-0">{parsedMedia.year}</span>
                ) : null}
                {video.videoMediaMetadata?.height && (
                  <span
                    className={`px-1.5 py-0.5 rounded border text-[10px] font-bold shrink-0 ${
                      video.videoMediaMetadata.height >= 2160
                        ? 'bg-amber-500/15 text-amber-300 border-amber-500/30 shadow-[0_0_8px_rgba(245,158,11,0.2)]'
                        : video.videoMediaMetadata.height >= 1080
                        ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30 shadow-[0_0_8px_rgba(6,182,212,0.2)]'
                        : 'bg-white/[0.08] text-gray-300 border-white/[0.05]'
                    }`}
                  >
                    {video.videoMediaMetadata.height >= 2160
                      ? '4K UHD'
                      : video.videoMediaMetadata.height >= 1080
                      ? '1080p'
                      : `${video.videoMediaMetadata.height}p`}
                  </span>
                )}
                <span className="hidden sm:inline text-gray-500">•</span>
                <span className="hidden sm:inline-flex items-center space-x-1 text-emerald-400">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  <span>Direct Stream</span>
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center space-x-1.5 sm:space-x-2 shrink-0">
            <button
              onClick={() => setShowHotkeysModal(true)}
              title="Keyboard Shortcuts (?)"
              className="hidden sm:flex w-8 h-8 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.06] text-gray-300 hover:text-white items-center justify-center transition-colors"
            >
              <PlayerIcons.Keyboard className="w-4 h-4" />
            </button>

            <button
              onClick={handleCopyLink}
              title="Copy stream URL for VLC or MPV"
              className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.06] text-gray-300 hover:text-white text-xs font-medium transition-colors flex items-center space-x-1 sm:space-x-1.5"
            >
              {copiedUrl ? (
                <>
                  <PlayerIcons.Check className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="text-emerald-400 text-[11px] sm:text-xs">Copied!</span>
                </>
              ) : (
                <>
                  <PlayerIcons.Copy className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">VLC / MPV Link</span>
                </>
              )}
            </button>

            <button
              onClick={onClose}
              className="hidden sm:flex w-8 h-8 rounded-xl bg-white/[0.05] hover:bg-red-500/20 hover:text-red-400 border border-white/[0.06] text-gray-300 items-center justify-center transition-colors"
              title="Close Player (Esc)"
            >
              <PlayerIcons.Close className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Video Canvas */}
        <div
          className={`relative w-full bg-black flex items-center justify-center overflow-hidden cursor-pointer ${
            isFullscreen ? 'flex-1 h-full' : 'flex-1 sm:flex-none sm:aspect-video'
          }`}
          onTouchStart={handleCanvasTouchStart}
          onTouchEnd={handleCanvasTouchEnd}
          onClick={() => handleScreenTap('click')}
          onContextMenu={(e) => e.preventDefault()}
        >
          <video
            ref={videoRef}
            controls={false}
            autoPlay
            playsInline
            preload="auto"
            style={getVideoStyle()}
            onContextMenu={(e) => e.preventDefault()}
            onLoadStart={handleLoadStart}
            onCanPlay={handleCanPlay}
            onWaiting={handleWaiting}
            onSeeking={handleSeeking}
            onSeeked={handleSeeked}
            onPlaying={handlePlaying}
            onPause={handlePause}
            onTimeUpdate={handleTimeUpdate}
            onProgress={updateBuffered}
            onError={handleError}
            className="focus:outline-none pointer-events-none"
          >
            Your browser does not support the video tag.
          </video>

          <MobileCenterControls
            visible={isControlsVisible && (!isBuffering || isLocalSeekRef.current)}
            isPlaying={isPlaying}
            onSkipBack={() => skipBy(-10)}
            onTogglePlay={togglePlay}
            onSkipForward={() => skipBy(10)}
            onInteraction={() => resetControlsTimer(true)}
          />

          {splashIcon && (
            <div className="hidden sm:flex absolute inset-0 items-center justify-center pointer-events-none z-30">
              <div className="w-16 h-16 rounded-full bg-black/60 backdrop-blur-md border border-white/20 text-white flex items-center justify-center shadow-2xl animate-pop-in">
                {splashIcon === 'play' ? <PlayerIcons.Play className="w-8 h-8 ml-1" /> : <PlayerIcons.Pause className="w-8 h-8" />}
              </div>
            </div>
          )}

          <SubtitleOverlay
            text={activeCueText}
            visible={selectedSubtitleId !== 'off'}
            isControlsVisible={isControlsVisible}
            size={subtitleSize}
          />

          {showAspectToast && (
            <div className="absolute top-14 sm:top-16 left-1/2 -translate-x-1/2 z-40 bg-black/80 backdrop-blur-xl border border-indigo-500/40 text-white text-xs font-semibold px-4 py-2 rounded-xl shadow-2xl animate-pop-in flex items-center space-x-2 pointer-events-none">
              <PlayerIcons.Aspect className="w-3.5 h-3.5 text-indigo-400" />
              <span>{showAspectToast}</span>
            </div>
          )}

          {showResumeToast && initialTime > 5 && (
            <div className="absolute top-14 sm:top-16 left-1/2 -translate-x-1/2 z-40 bg-black/90 backdrop-blur-xl border border-indigo-500/40 text-white text-[11px] sm:text-xs px-3 sm:px-3.5 py-1 sm:py-1.5 rounded-full shadow-2xl animate-pop-in flex items-center space-x-2 pointer-events-auto whitespace-nowrap max-w-[92%]">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
              <span className="text-gray-200 font-medium whitespace-nowrap">
                Resumed from <span className="font-mono text-indigo-300 font-semibold">{formatTimestamp(initialTime)}</span>
              </span>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  seekTo(0);
                  setShowResumeToast(false);
                }}
                className="px-2 py-0.5 bg-white/10 hover:bg-white/20 text-white rounded-md text-[10px] font-semibold transition-colors shrink-0"
              >
                Start Over
              </button>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setShowResumeToast(false);
                }}
                className="text-gray-400 hover:text-white text-xs pl-0.5 shrink-0"
              >
                ✕
              </button>
            </div>
          )}

          {isBuffering && !playbackError && (
            <div className="absolute inset-0 z-20 flex items-center justify-center pointer-events-none">
              <div className="flex flex-col items-center justify-center gap-3 px-6 py-4 rounded-2xl bg-black/55 backdrop-blur-md border border-white/10 shadow-2xl">
                <Loader size="lg" />
                <p className="text-xs font-medium text-gray-200 tracking-wide font-mono whitespace-nowrap">
                  Streaming from Google Drive...
                </p>
              </div>
            </div>
          )}

          {playbackError && (
            <PlayerErrorOverlay
              message={playbackError.message}
              copiedUrl={copiedUrl}
              onRetry={() => {
                setPlaybackError(null);
                setHlsRetryNonce((prev) => prev + 1);
              }}
              onCopyLink={handleCopyLink}
            />
          )}
        </div>

        {/* Bottom Glass Controls Capsule */}
        <div
          className={`absolute bottom-0 left-0 right-0 z-30 p-2 sm:p-4 pb-3 sm:pb-5 bg-gradient-to-t from-black/95 via-black/50 to-transparent transition-opacity duration-300 ${
            isControlsVisible ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
          }`}
          onClick={(e) => {
            e.stopPropagation();
            if (activeMenu) setActiveMenu(null);
            resetControlsTimer(true);
          }}
          onTouchStart={() => resetControlsTimer(true)}
        >
          <div className="bg-[#090c14]/90 sm:bg-[#090c14]/85 backdrop-blur-2xl border border-white/[0.08] rounded-2xl sm:rounded-3xl p-2 sm:px-4 sm:py-3 shadow-[0_20px_50px_rgba(0,0,0,0.85)] relative">
            <PlayerTimeline
              knownTotalDuration={knownTotalDuration}
              currentTime={currentTime}
              progressPercent={progressPercent}
              bufferedPercent={bufferedPercent}
              serverCachedPercent={serverCachedPercent}
              hoverTime={hoverTime}
              hoverPosition={hoverPosition}
              onMouseMove={handleScrubberMouseMove}
              onMouseLeave={() => setHoverTime(null)}
              onSeek={seekTo}
              onInteraction={() => resetControlsTimer(true)}
            />

            <div className="flex items-center justify-between gap-1 sm:gap-2">
              <div className="flex items-center space-x-1 sm:space-x-1.5 shrink-0 min-w-0">
                <button
                  onClick={togglePlay}
                  className="w-7 h-7 sm:w-9 sm:h-9 rounded-xl bg-white/[0.08] hover:bg-white/[0.16] text-white flex items-center justify-center transition-all active:scale-95 shrink-0"
                  title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
                >
                  {isPlaying ? <PlayerIcons.Pause className="w-3.5 h-3.5 sm:w-4 sm:h-4" /> : <PlayerIcons.Play className="w-3.5 h-3.5 sm:w-4 sm:h-4 ml-0.5" />}
                </button>

                <button
                  onClick={() => skipBy(-10)}
                  className="hidden min-[420px]:flex sm:flex w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] text-gray-300 hover:text-white items-center justify-center transition-all shrink-0"
                  title="Rewind 10s (Left Arrow)"
                >
                  <PlayerIcons.Rewind10 className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                </button>

                <button
                  onClick={() => skipBy(10)}
                  className="hidden min-[420px]:flex sm:flex w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] text-gray-300 hover:text-white items-center justify-center transition-all shrink-0"
                  title="Forward 10s (Right Arrow)"
                >
                  <PlayerIcons.Forward10 className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                </button>

                <div
                  className="hidden sm:flex relative items-center space-x-1"
                  onMouseEnter={() => setShowVolumeSlider(true)}
                  onMouseLeave={() => setShowVolumeSlider(false)}
                >
                  <button
                    onClick={() => {
                      if (videoRef.current) {
                        videoRef.current.muted = !isMuted;
                        setIsMuted(!isMuted);
                      }
                    }}
                    className="w-8 h-8 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] text-gray-300 hover:text-white flex items-center justify-center transition-colors"
                    title="Mute / Unmute (M)"
                  >
                    {isMuted || volume === 0 ? (
                      <PlayerIcons.VolumeMute className="w-4 h-4 text-red-400" />
                    ) : (
                      <PlayerIcons.VolumeHigh className="w-4 h-4" />
                    )}
                  </button>

                  <div className={`transition-all duration-200 overflow-hidden flex items-center ${showVolumeSlider ? 'w-20 opacity-100 mr-2' : 'w-0 opacity-0'}`}>
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step="0.05"
                      value={isMuted ? 0 : volume}
                      onChange={(e) => {
                        const v = parseFloat(e.target.value);
                        setVolume(v);
                        if (videoRef.current) {
                          videoRef.current.volume = v;
                          videoRef.current.muted = v === 0;
                        }
                        setIsMuted(v === 0);
                      }}
                      className="volume-slider w-full"
                    />
                  </div>
                </div>

                <div className="font-mono text-[10px] sm:text-xs text-gray-300 flex items-center space-x-1 pl-1 select-none whitespace-nowrap">
                  <span className="text-white font-medium">{formatTimestamp(currentTime)}</span>
                  <span className="text-gray-500">/</span>
                  <span className="text-gray-400">
                    {knownTotalDuration > 0 ? formatTimestamp(knownTotalDuration) : isProbingTracks ? '...' : '--:--'}
                  </span>
                </div>
              </div>

              <div className="flex items-center space-x-1 sm:space-x-1.5 shrink-0">
                <AudioMenu
                  isOpen={activeMenu === 'audio'}
                  onToggle={() => setActiveMenu((prev) => (prev === 'audio' ? null : 'audio'))}
                  audioTracks={audioTracks}
                  selectedAudioIndex={selectedAudioIndex}
                  audioButtonLabel={audioButtonLabel}
                  isProbingTracks={isProbingTracks}
                  onSelectTrack={handleAudioTrackChange}
                  onCloseMenu={() => setActiveMenu(null)}
                />

                <SubtitleMenu
                  isOpen={activeMenu === 'subtitles'}
                  onToggle={() => setActiveMenu((prev) => (prev === 'subtitles' ? null : 'subtitles'))}
                  subtitleTracks={subtitleTracks}
                  selectedSubtitleId={selectedSubtitleId}
                  subtitleButtonLabel={subtitleButtonLabel}
                  isProbingTracks={isProbingTracks}
                  subtitleOffset={subtitleOffset}
                  subtitleSize={subtitleSize}
                  onSelectSubtitle={handleSubtitleChange}
                  onUploadClick={() => fileInputRef.current?.click()}
                  onOffsetChange={setSubtitleOffset}
                  onOffsetReset={() => setSubtitleOffset(0)}
                  onSizeChange={setSubtitleSize}
                  onCloseMenu={() => setActiveMenu(null)}
                />

                <SpeedMenu
                  isOpen={activeMenu === 'speed'}
                  onToggle={() => setActiveMenu((prev) => (prev === 'speed' ? null : 'speed'))}
                  playbackSpeed={playbackSpeed}
                  onSpeedChange={handleSpeedChange}
                />

                <button
                  onClick={cycleAspectRatio}
                  className="w-7 h-7 sm:w-auto sm:h-8 px-0 sm:px-2.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.06] text-gray-300 hover:text-white text-[11px] sm:text-xs font-medium flex items-center justify-center transition-colors shrink-0"
                  title="Cycle Aspect Ratio (C or A)"
                >
                  <PlayerIcons.Aspect className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="hidden lg:inline capitalize ml-1">{aspectRatio}</span>
                </button>

                <button
                  onClick={toggleFullscreen}
                  className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.06] text-gray-300 hover:text-white flex items-center justify-center transition-colors shrink-0"
                  title="Toggle Fullscreen (F)"
                >
                  {isFullscreen ? <PlayerIcons.ExitFullscreen className="w-3.5 h-3.5 sm:w-4 sm:h-4" /> : <PlayerIcons.Fullscreen className="w-3.5 h-3.5 sm:w-4 sm:h-4" />}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {showHotkeysModal && <HotkeysModal onClose={() => setShowHotkeysModal(false)} />}
    </div>
  );
};

export default VideoPlayer;
