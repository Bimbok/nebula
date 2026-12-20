import React from 'react';
import { PlayerIcons } from './PlayerIcons';

interface SpeedMenuProps {
  isOpen: boolean;
  onToggle: () => void;
  playbackSpeed: number;
  onSpeedChange: (speed: number) => void;
}

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2];

const SpeedMenu: React.FC<SpeedMenuProps> = ({ isOpen, onToggle, playbackSpeed, onSpeedChange }) => (
  <div className="relative">
    <button
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      className={`h-7 sm:h-8 px-1.5 sm:px-2 rounded-xl border text-[10px] sm:text-xs font-mono font-medium flex items-center justify-center transition-colors ${
        isOpen
          ? 'bg-amber-500/30 text-white border-amber-500/50 shadow-[0_0_12px_rgba(245,158,11,0.3)]'
          : playbackSpeed !== 1
          ? 'bg-amber-500/15 border-amber-500/30 text-amber-300'
          : 'bg-white/[0.04] hover:bg-white/[0.08] border-white/[0.06] text-gray-300 hover:text-white'
      }`}
      title="Playback Speed"
    >
      <span>{playbackSpeed}x</span>
    </button>

    {isOpen && (
      <div
        className="absolute bottom-full right-0 mb-3 w-40 max-w-[calc(100vw-24px)] glass-panel rounded-2xl p-2 shadow-2xl z-50 animate-pop-in border border-white/10"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-2.5 py-1 mb-1 border-b border-white/[0.08] text-xs font-semibold text-white flex items-center space-x-1.5">
          <PlayerIcons.Speed className="w-3.5 h-3.5 text-amber-400" />
          <span>Playback Speed</span>
        </div>
        <div className="space-y-0.5">
          {SPEED_OPTIONS.map((speed) => {
            const isSelected = playbackSpeed === speed;
            return (
              <button
                key={speed}
                onClick={() => onSpeedChange(speed)}
                className={`w-full text-left px-2.5 py-1.5 rounded-xl text-xs flex items-center justify-between transition-colors ${
                  isSelected
                    ? 'bg-amber-500/20 text-amber-300 font-semibold border border-amber-500/30'
                    : 'text-gray-300 hover:bg-white/[0.06] hover:text-white'
                }`}
              >
                <span>{speed === 1 ? '1.0x (Normal)' : `${speed}x`}</span>
                {isSelected && <PlayerIcons.Check className="w-3.5 h-3.5 text-amber-400" />}
              </button>
            );
          })}
        </div>
      </div>
    )}
  </div>
);

export default SpeedMenu;
