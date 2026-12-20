import React from 'react';
import { formatTimestamp } from './PlayerIcons';

interface PlayerTimelineProps {
  scrubberContainerRef: React.RefObject<HTMLDivElement | null>;
  knownTotalDuration: number;
  currentTime: number;
  progressPercent: number;
  bufferedPercent: number;
  serverCachedPercent: number;
  hoverTime: number | null;
  hoverPosition: number;
  onMouseMove: (e: React.MouseEvent<HTMLDivElement>) => void;
  onMouseLeave: () => void;
  onClick: (e: React.MouseEvent<HTMLDivElement>) => void;
  onSeek: (time: number) => void;
  onInteraction: () => void;
}

const PlayerTimeline: React.FC<PlayerTimelineProps> = ({
  scrubberContainerRef,
  knownTotalDuration,
  currentTime,
  progressPercent,
  bufferedPercent,
  serverCachedPercent,
  hoverTime,
  hoverPosition,
  onMouseMove,
  onMouseLeave,
  onClick,
  onSeek,
  onInteraction,
}) => (
  <div className="relative mb-2 sm:mb-2.5">
    {hoverTime !== null && knownTotalDuration > 0 && (
      <div
        className="absolute -top-8 -translate-x-1/2 bg-black/90 text-white font-mono text-[11px] px-2 py-0.5 rounded-lg border border-white/20 pointer-events-none shadow-xl backdrop-blur-md whitespace-nowrap"
        style={{ left: `${hoverPosition}%` }}
      >
        {formatTimestamp(hoverTime)}
      </div>
    )}

    <div
      ref={scrubberContainerRef}
      onClick={onClick}
      onMouseMove={onMouseMove}
      onMouseLeave={onMouseLeave}
      className="relative h-1.5 hover:h-2 rounded-full cursor-pointer transition-all duration-150 overflow-hidden group flex items-center bg-white/[0.12]"
    >
      {/* Server-side Disk Cache Lookahead Bar (up to 6 min ahead) */}
      {serverCachedPercent > 0 && (
        <div
          className="absolute left-0 top-0 bottom-0 bg-indigo-400/[0.2] rounded-full transition-all duration-300 pointer-events-none"
          style={{ width: `${Math.min(100, Math.max(progressPercent, bufferedPercent, serverCachedPercent))}%` }}
        />
      )}

      {/* Browser RAM Buffered Lookahead Bar (up to 5 min ahead) */}
      <div
        className="absolute left-0 top-0 bottom-0 bg-white/[0.28] rounded-full transition-all duration-150 pointer-events-none"
        style={{ width: `${Math.min(100, Math.max(progressPercent, bufferedPercent))}%` }}
      />

      {/* Played Progress Gradient Bar */}
      <div
        className="h-full bg-gradient-to-r from-cyan-400 via-indigo-500 to-purple-400 rounded-full transition-all duration-75 relative shadow-[0_0_12px_rgba(99,102,241,0.6)] z-10 pointer-events-none"
        style={{ width: `${progressPercent}%` }}
      />
    </div>

    <input
      type="range"
      min="0"
      max={knownTotalDuration > 0 ? knownTotalDuration : 1}
      step="0.5"
      value={knownTotalDuration > 0 ? currentTime : 0}
      disabled={knownTotalDuration <= 0}
      onChange={(e) => {
        onInteraction();
        onSeek(parseFloat(e.target.value));
      }}
      className="scrubber-slider absolute inset-0 w-full h-full opacity-0 cursor-pointer"
    />
  </div>
);

export default PlayerTimeline;
