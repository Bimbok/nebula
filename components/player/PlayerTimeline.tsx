import React, { useRef, useState } from 'react';
import { formatTimestamp } from './PlayerIcons';

interface PlayerTimelineProps {
  knownTotalDuration: number;
  currentTime: number;
  progressPercent: number;
  bufferedPercent: number;
  serverCachedPercent: number;
  hoverTime: number | null;
  hoverPosition: number;
  onMouseMove: (e: React.MouseEvent<HTMLDivElement>) => void;
  onMouseLeave: () => void;
  onSeek: (time: number) => void;
  onInteraction: () => void;
}

const PlayerTimeline: React.FC<PlayerTimelineProps> = ({
  knownTotalDuration,
  currentTime,
  progressPercent,
  bufferedPercent,
  serverCachedPercent,
  hoverTime,
  hoverPosition,
  onMouseMove,
  onMouseLeave,
  onSeek,
  onInteraction,
}) => {
  // Preview position while dragging. Tracked in a ref as well as state so
  // overlapping release events (pointerup/mouseup/touchend) commit only once.
  const [scrubValue, setScrubValue] = useState<number | null>(null);
  const scrubValueRef = useRef<number | null>(null);

  const commitScrub = () => {
    const target = scrubValueRef.current;
    if (target === null) return;
    scrubValueRef.current = null;
    setScrubValue(null);
    onSeek(target);
  };

  const displayValue =
    scrubValue !== null && knownTotalDuration > 0
      ? Math.min(scrubValue, knownTotalDuration)
      : currentTime;
  const displayPercent =
    scrubValue !== null && knownTotalDuration > 0
      ? (displayValue / knownTotalDuration) * 100
      : progressPercent;

  return (
    // Hover handlers live on this wrapper (not the inner bar) because the
    // invisible range input covers the bar and its events bubble up to here.
    <div className="relative mb-2 sm:mb-2.5" onMouseMove={onMouseMove} onMouseLeave={onMouseLeave}>
      {hoverTime !== null && knownTotalDuration > 0 && (
        <div
          className="absolute -top-8 -translate-x-1/2 bg-black/90 text-white font-mono text-[11px] px-2 py-0.5 rounded-lg border border-white/20 pointer-events-none shadow-xl backdrop-blur-md whitespace-nowrap"
          style={{ left: `${hoverPosition}%` }}
        >
          {formatTimestamp(hoverTime)}
        </div>
      )}

      <div className="relative h-1.5 hover:h-2 rounded-full cursor-pointer transition-all duration-150 overflow-hidden group flex items-center bg-white/[0.12]">
        {/* Server-side Disk Cache Lookahead Bar (up to 6 min ahead) */}
        {serverCachedPercent > 0 && (
          <div
            className="absolute left-0 top-0 bottom-0 bg-indigo-400/[0.2] rounded-full transition-all duration-300 pointer-events-none"
            style={{ width: `${Math.min(100, Math.max(displayPercent, bufferedPercent, serverCachedPercent))}%` }}
          />
        )}

        {/* Browser RAM Buffered Lookahead Bar (up to 5 min ahead) */}
        <div
          className="absolute left-0 top-0 bottom-0 bg-white/[0.28] rounded-full transition-all duration-150 pointer-events-none"
          style={{ width: `${Math.min(100, Math.max(displayPercent, bufferedPercent))}%` }}
        />

        {/* Played Progress Gradient Bar */}
        <div
          className="h-full bg-gradient-to-r from-cyan-400 via-indigo-500 to-purple-400 rounded-full transition-all duration-75 relative shadow-[0_0_12px_rgba(99,102,241,0.6)] z-10 pointer-events-none"
          style={{ width: `${displayPercent}%` }}
        />
      </div>

      <input
        type="range"
        min="0"
        max={knownTotalDuration > 0 ? knownTotalDuration : 1}
        step="0.5"
        value={knownTotalDuration > 0 ? displayValue : 0}
        disabled={knownTotalDuration <= 0}
        onChange={(e) => {
          onInteraction();
          if (knownTotalDuration > 0) {
            const val = parseFloat(e.target.value);
            scrubValueRef.current = val;
            setScrubValue(val);
          }
        }}
        onPointerUp={(e) => {
          commitScrub();
          // Release focus so player hotkeys (Space, arrows) keep working.
          (e.currentTarget as HTMLInputElement).blur();
        }}
        onPointerCancel={() => commitScrub()}
        onMouseUp={() => commitScrub()}
        onTouchEnd={() => commitScrub()}
        onKeyUp={(e) => {
          if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) {
            commitScrub();
          }
        }}
        className="scrubber-slider absolute inset-0 w-full h-full opacity-0 cursor-pointer"
      />
    </div>
  );
};

export default PlayerTimeline;
