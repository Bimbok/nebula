import React, { useState, useRef, useEffect, useMemo } from 'react';
import { GoogleDriveFile } from '../types';
import { getWatchProgress } from '../services/watchProgressService';
import { parseMediaTitle } from '../services/mediaTitleParser';
import { getStoredAccessToken, buildThumbnailUrl } from '../utils/authToken';
import { formatDurationMillis, formatFileSize } from '../utils/mediaFormat';
import { PlayIcon } from './common/PlayIcon';
import ResolutionBadge from './common/ResolutionBadge';

interface VideoItemProps {
  video: GoogleDriveFile;
  onSelect: (video: GoogleDriveFile) => void;
}

const VideoItem: React.FC<VideoItemProps> = ({ video, onSelect }) => {
  const itemRef = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState<boolean>(false);
  const [imgLoaded, setImgLoaded] = useState<boolean>(false);
  const [imgError, setImgError] = useState<boolean>(false);
  const [watchProgress, setWatchProgress] = useState(() => getWatchProgress(video.id));

  const parsed = useMemo(() => parseMediaTitle(video.name), [video.name]);
  const token = getStoredAccessToken();

  // Update progress if changed elsewhere
  useEffect(() => {
    const handleUpdate = (e: any) => {
      if (!e?.detail?.fileId || e.detail.fileId === video.id) {
        setWatchProgress(getWatchProgress(video.id));
      }
    };
    window.addEventListener('nebula_watch_progress_updated', handleUpdate);
    return () => window.removeEventListener('nebula_watch_progress_updated', handleUpdate);
  }, [video.id]);

  // Viewport intersection observer for true lazy loading of thumbnail
  useEffect(() => {
    if (!itemRef.current) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: '300px' }
    );

    observer.observe(itemRef.current);

    return () => observer.disconnect();
  }, []);

  const thumbSrc = buildThumbnailUrl(video.id, token, video.thumbnailLink);

  const ext = (video.name.split('.').pop() || 'VID').toUpperCase().slice(0, 4);
  const height = video.videoMediaMetadata?.height;

  return (
    <div
      ref={itemRef}
      onClick={() => onSelect(video)}
      className="group cursor-pointer glass-card rounded-2xl overflow-hidden transition-all duration-300 transform hover:-translate-y-1.5 flex flex-col relative"
    >
      {/* 16:9 Thumbnail Area */}
      <div className="relative aspect-video bg-[#07090f] overflow-hidden flex items-center justify-center">
        {/* Placeholder skeleton */}
        {(!imgLoaded || !inView) && !imgError && (
          <div className="absolute inset-0 bg-white/[0.02] animate-pulse flex items-center justify-center">
            <PlayIcon className="w-8 h-8 text-white/10" />
          </div>
        )}

        {/* Thumbnail Image */}
        {inView && !imgError ? (
          <img
            src={thumbSrc}
            alt={video.name}
            loading="lazy"
            referrerPolicy="no-referrer"
            onLoad={() => setImgLoaded(true)}
            onError={() => setImgError(true)}
            className={`w-full h-full object-cover transition-transform duration-700 ease-out group-hover:scale-105 ${
              imgLoaded ? 'opacity-100' : 'opacity-0'
            }`}
          />
        ) : imgError ? (
          <div className="w-full h-full flex flex-col items-center justify-center bg-white/[0.02] text-gray-500 p-2 text-center">
            <PlayIcon className="w-8 h-8 mb-1 opacity-25 text-gray-400" />
            <span className="text-[10px] font-mono text-gray-500">Video</span>
          </div>
        ) : null}

        {/* Multi-stop cinematic dark vignette */}
        <div className="absolute inset-0 bg-gradient-to-t from-[#0c0f18] via-black/20 to-black/30 opacity-70 group-hover:opacity-40 transition-opacity" />

        {/* Floating Play Button on Hover */}
        <div className="absolute inset-0 flex items-center justify-center">
          <div className="w-12 h-12 rounded-full bg-gradient-to-tr from-indigo-600 via-indigo-500 to-cyan-500 text-white flex items-center justify-center shadow-[0_0_24px_rgba(99,102,241,0.65)] opacity-0 group-hover:opacity-100 scale-75 group-hover:scale-100 transition-all duration-300">
            <PlayIcon className="w-5 h-5 ml-0.5" />
          </div>
        </div>

        <ResolutionBadge
          height={height}
          variant="overlay"
          className="absolute top-2.5 left-2.5"
        />

        {/* Duration Badge */}
        {video.videoMediaMetadata?.durationMillis && (
          <div className="absolute bottom-2.5 right-2.5 bg-black/80 backdrop-blur-md text-white text-[10px] font-mono font-medium px-2 py-0.5 rounded-md shadow-sm border border-white/10">
            {formatDurationMillis(video.videoMediaMetadata.durationMillis)}
          </div>
        )}

        {/* Watch Progress Bar */}
        {watchProgress && watchProgress.progressPercent > 0 && (
          <div className="absolute bottom-0 left-0 right-0 h-1 bg-black/60 overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-cyan-400 via-indigo-500 to-purple-500 rounded-r-full shadow-[0_0_8px_rgba(99,102,241,0.9)]"
              style={{ width: `${watchProgress.progressPercent}%` }}
            />
          </div>
        )}
      </div>

      {/* Info Details */}
      <div className="p-3.5 flex flex-col flex-1 justify-between">
        <div>
          <h3
            className="text-xs sm:text-sm font-semibold text-gray-100 line-clamp-1 group-hover:text-indigo-300 transition-colors duration-200 tracking-tight"
            title={video.name}
          >
            {parsed.cleanTitle}
          </h3>

          <div className="flex items-center space-x-2 text-[11px] text-gray-400 mt-1">
            {parsed.isEpisode ? (
              <span className="font-medium text-cyan-400/90 font-mono text-[11px] tracking-wide">
                {parsed.displayState}
              </span>
            ) : parsed.year ? (
              <span className="font-mono text-[11px] text-gray-400">
                {parsed.year}
              </span>
            ) : (
              <span className="text-[11px] text-gray-500 font-mono">
                Video
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between text-[11px] text-gray-400 mt-3 pt-2.5 border-t border-white/[0.05]">
          <span className="font-mono text-gray-400 text-[11px]">
            {formatFileSize(video.size) || 'Nebula Stream'}
          </span>
          <span className="text-[9px] uppercase font-mono font-bold tracking-wider text-gray-400 bg-white/[0.04] px-1.5 py-0.5 rounded border border-white/[0.05]">
            {ext}
          </span>
        </div>
      </div>
    </div>
  );
};

export default VideoItem;
