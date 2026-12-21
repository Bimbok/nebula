import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { GoogleDriveFile, AudioTrackInfo, SubtitleTrackInfo } from '../types';
import Loader from './Loader';
import { getWatchProgress, saveWatchProgress } from '../services/watchProgressService';
import { discordPresenceService } from '../services/discordPresenceService';
import { parseMediaTitle } from '../services/mediaTitleParser';
import { getStoredAccessToken } from '../utils/authToken';
import { copyTextToClipboard } from '../utils/clipboard';
import { useHlsPlayback } from '../hooks/useHlsPlayback';
import { useSubtitleTrack } from '../hooks/useSubtitleTrack';
import { PlayerIcons, formatTimestamp } from './player/PlayerIcons';
import PlayerHeader from './player/PlayerHeader';
import PlayerControlsBar from './player/PlayerControlsBar';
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
  // Bumped whenever a seek must establish a brand-new server-side stream session.
  // resumeTime alone must NOT re-trigger the HLS engine because it also changes
  // when the client adopts the server's true keyframe anchor.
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

  const lastSavedTimeRef = useRef<number>(initialTime);
  const isSeekingRef = useRef<boolean>(false);
  const seekTargetTimeRef = useRef<number>(initialTime);
  const pendingStreamSeekRef = useRef<boolean>(false);
  const touchStartPosRef = useRef<{ x: number; y: number } | null>(null);
  const lastTouchTimeRef = useRef<number>(0);

  // Reactive token state synchronized with silent background refreshes
  const [currentToken, setCurrentToken] = useState<string>(getStoredAccessToken);

  useEffect(() => {
    const handleTokenRefreshed = (e: any) => {
      if (e.detail && typeof e.detail === 'string') setCurrentToken(e.detail);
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

  // Adopt server-reported true content anchor (X-Nebula-Start-Time) without re-creating the engine.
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

  const handleAddSubtitleTrack = useCallback((track: SubtitleTrackInfo) => {
    setSubtitleTracks((prev) => [...prev, track]);
  }, []);

  const {
    activeCueText,
    syncSubtitleCue,
    previewCueAt,
    clearActiveCue,
    handleLocalSubtitleUpload,
  } = useSubtitleTrack({
    videoId: video.id,
    videoRef,
    tokenRef,
    resumeTime,
    selectedSubtitleId,
    subtitleTracks,
    subtitleOffset,
    isSeekingRef,
    seekTargetTimeRef,
    pendingStreamSeekRef,
    onAddTrack: handleAddSubtitleTrack,
    onSelectSubtitleId: setSelectedSubtitleId,
  });

  // Auto-dismiss resume toast
  useEffect(() => {
    if (!showResumeToast) return;
    const t = setTimeout(() => setShowResumeToast(false), 4500);
    return () => clearTimeout(t);
  }, [showResumeToast]);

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
      if (source === 'touch') lastTouchTimeRef.current = now;
      else if (now - lastTouchTimeRef.current < 450) return;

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
      previewCueAt(clamped);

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
    [resumeTime, persistCurrentProgress, video.name, previewCueAt, hlsRef]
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
    clearActiveCue();
    setSelectedSubtitleId(subIdStr);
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

  const handleCanPlay = () => {
    setIsBuffering(false);
    if (videoRef.current && videoRef.current.playbackRate !== playbackSpeed) {
      videoRef.current.playbackRate = playbackSpeed;
    }
    syncSubtitleCue();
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
    if (Math.abs(absTime - lastSavedTimeRef.current) >= 4) persistCurrentProgress(absTime);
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

        <PlayerHeader
          video={video}
          parsedMedia={parsedMedia}
          visible={isControlsVisible}
          copiedUrl={copiedUrl}
          onClose={onClose}
          onOpenHotkeys={() => setShowHotkeysModal(true)}
          onCopyLink={handleCopyLink}
          onHeaderClick={() => {
            if (activeMenu) setActiveMenu(null);
            resetControlsTimer(true);
          }}
        />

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
            onLoadStart={() => {
              setIsBuffering(true);
              setPlaybackError(null);
            }}
            onCanPlay={handleCanPlay}
            onWaiting={() => {
              if (!isLocalSeekRef.current) setIsBuffering(true);
            }}
            onSeeking={() => {
              if (!pendingStreamSeekRef.current) isSeekingRef.current = true;
            }}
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

        <PlayerControlsBar
          visible={isControlsVisible}
          isPlaying={isPlaying}
          currentTime={currentTime}
          knownTotalDuration={knownTotalDuration}
          progressPercent={progressPercent}
          bufferedPercent={bufferedPercent}
          serverCachedPercent={serverCachedPercent}
          hoverTime={hoverTime}
          hoverPosition={hoverPosition}
          volume={volume}
          isMuted={isMuted}
          showVolumeSlider={showVolumeSlider}
          activeMenu={activeMenu}
          audioTracks={audioTracks}
          selectedAudioIndex={selectedAudioIndex}
          audioButtonLabel={audioButtonLabel}
          subtitleTracks={subtitleTracks}
          selectedSubtitleId={selectedSubtitleId}
          subtitleButtonLabel={subtitleButtonLabel}
          isProbingTracks={isProbingTracks}
          subtitleOffset={subtitleOffset}
          subtitleSize={subtitleSize}
          playbackSpeed={playbackSpeed}
          aspectRatio={aspectRatio}
          isFullscreen={isFullscreen}
          onContainerClick={() => {
            if (activeMenu) setActiveMenu(null);
            resetControlsTimer(true);
          }}
          onInteraction={() => resetControlsTimer(true)}
          onScrubberMouseMove={handleScrubberMouseMove}
          onScrubberMouseLeave={() => setHoverTime(null)}
          onSeek={seekTo}
          onTogglePlay={togglePlay}
          onSkipBy={skipBy}
          onToggleMute={() => {
            if (videoRef.current) {
              videoRef.current.muted = !isMuted;
              setIsMuted(!isMuted);
            }
          }}
          onVolumeChange={(v) => {
            setVolume(v);
            if (videoRef.current) {
              videoRef.current.volume = v;
              videoRef.current.muted = v === 0;
            }
            setIsMuted(v === 0);
          }}
          onShowVolumeSlider={setShowVolumeSlider}
          onToggleMenu={(menu) => setActiveMenu((prev) => (prev === menu ? null : menu))}
          onCloseMenu={() => setActiveMenu(null)}
          onSelectAudioTrack={handleAudioTrackChange}
          onSelectSubtitle={handleSubtitleChange}
          onUploadSubtitleClick={() => fileInputRef.current?.click()}
          onSubtitleOffsetChange={setSubtitleOffset}
          onSubtitleOffsetReset={() => setSubtitleOffset(0)}
          onSubtitleSizeChange={setSubtitleSize}
          onSpeedChange={handleSpeedChange}
          onCycleAspectRatio={cycleAspectRatio}
          onToggleFullscreen={toggleFullscreen}
        />
      </div>

      {showHotkeysModal && <HotkeysModal onClose={() => setShowHotkeysModal(false)} />}
    </div>
  );
};

export default VideoPlayer;
