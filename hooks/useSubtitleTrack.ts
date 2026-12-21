import type React from 'react';
import { useState, useEffect, useCallback, useRef } from 'react';
import { SubtitleTrackInfo } from '../types';
import {
  SubtitleCue,
  SUPPORTED_SUBTITLE_EXTENSIONS,
  convertSubtitleToVtt,
  parseWebVttCues,
  findActiveCueText,
} from '../services/subtitleParser';

interface UseSubtitleTrackOptions {
  videoId: string;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  tokenRef: React.RefObject<string>;
  resumeTime: number;
  selectedSubtitleId: string;
  subtitleTracks: SubtitleTrackInfo[];
  subtitleOffset: number;
  isSeekingRef: React.RefObject<boolean>;
  seekTargetTimeRef: React.RefObject<number>;
  pendingStreamSeekRef: React.RefObject<boolean>;
  onAddTrack: (track: SubtitleTrackInfo) => void;
  onSelectSubtitleId: (id: string) => void;
}

export function useSubtitleTrack({
  videoId,
  videoRef,
  tokenRef,
  resumeTime,
  selectedSubtitleId,
  subtitleTracks,
  subtitleOffset,
  isSeekingRef,
  seekTargetTimeRef,
  pendingStreamSeekRef,
  onAddTrack,
  onSelectSubtitleId,
}: UseSubtitleTrackOptions) {
  const [subtitleCues, setSubtitleCues] = useState<SubtitleCue[]>([]);
  const [activeCueText, setActiveCueText] = useState<string | null>(null);

  const subtitleAbortRef = useRef<AbortController | null>(null);
  const subtitleRequestIdRef = useRef<number>(0);
  const customSubtitleUrlsRef = useRef<Set<string>>(new Set());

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
    [selectedSubtitleId, subtitleCues, resumeTime, subtitleOffset, videoRef, isSeekingRef, seekTargetTimeRef]
  );

  useEffect(() => {
    syncSubtitleCue();
  }, [subtitleCues, syncSubtitleCue]);

  const previewCueAt = useCallback(
    (timeSeconds: number) => {
      if (subtitleCues.length > 0 && selectedSubtitleId !== 'off') {
        setActiveCueText(findActiveCueText(subtitleCues, timeSeconds - subtitleOffset));
      }
    },
    [subtitleCues, selectedSubtitleId, subtitleOffset]
  );

  const clearActiveCue = useCallback(() => {
    setActiveCueText(null);
    setSubtitleCues([]);
  }, []);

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
        const authToken = tokenRef.current || '';
        const subUrl = `/api/subtitles?fileId=${videoId}&streamIndex=${matched.streamIndex}&token=${encodeURIComponent(authToken)}${matched.isBitmap ? '&isBitmap=true' : ''}`;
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
  }, [selectedSubtitleId, subtitleTracks, videoId, tokenRef]);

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
  }, [subtitleCues, selectedSubtitleId, resumeTime, syncSubtitleCue, videoRef, isSeekingRef, seekTargetTimeRef, pendingStreamSeekRef]);

  const handleLocalSubtitleUpload = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (event) => {
        const content = event.target?.result as string;
        if (!content) return;
        const extension = file.name.split('.').pop()?.toLowerCase() || '';
        if (!SUPPORTED_SUBTITLE_EXTENSIONS.includes(extension)) {
          window.alert(
            'This subtitle format is not supported yet. Supported text formats: SRT, VTT, ASS, SSA, SBV, MicroDVD SUB, LRC, TTML, DFXP, and XML-based timed text.'
          );
          return;
        }
        const vttContent = convertSubtitleToVtt(file.name, content);
        if (!/^WEBVTT(?:\s|$)/.test(vttContent.trimStart()) || !vttContent.includes('-->')) {
          window.alert(
            'Could not find valid timed subtitle cues in this file. Bitmap subtitles such as IDX/SUB, SUP, and PGS need OCR conversion first.'
          );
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
        onAddTrack(newTrack);
        onSelectSubtitleId(newTrack.id.toString());
      };
      reader.onerror = () => window.alert('Could not read this subtitle file.');
      reader.readAsText(file);
      e.target.value = '';
    },
    [onAddTrack, onSelectSubtitleId]
  );

  // Revoke any uploaded subtitle blob URLs on unmount
  useEffect(() => {
    return () => {
      for (const url of customSubtitleUrlsRef.current) {
        try {
          URL.revokeObjectURL(url);
        } catch {}
      }
      customSubtitleUrlsRef.current.clear();
    };
  }, []);

  return {
    activeCueText,
    syncSubtitleCue,
    previewCueAt,
    clearActiveCue,
    handleLocalSubtitleUpload,
  };
}
