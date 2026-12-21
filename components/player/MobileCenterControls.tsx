import React from 'react';
import { PlayerIcons } from './PlayerIcons';

interface MobileCenterControlsProps {
  visible: boolean;
  isPlaying: boolean;
  onSkipBack: () => void;
  onTogglePlay: () => void;
  onSkipForward: () => void;
  onInteraction: () => void;
}

const MobileCenterControls: React.FC<MobileCenterControlsProps> = ({
  visible,
  isPlaying,
  onSkipBack,
  onTogglePlay,
  onSkipForward,
  onInteraction,
}) => (
  <div
    className={`sm:hidden absolute inset-0 flex items-center justify-center space-x-6 pointer-events-none transition-opacity duration-200 z-25 ${
      visible ? 'opacity-100' : 'opacity-0'
    }`}
  >
    <button
      onClick={(e) => {
        e.stopPropagation();
        onSkipBack();
        onInteraction();
      }}
      // Keep the canvas touch-tap detector from also toggling control visibility
      onTouchEnd={(e) => e.stopPropagation()}
      className="pointer-events-auto w-12 h-12 rounded-full bg-black/60 backdrop-blur-md border border-white/15 text-white flex items-center justify-center active:scale-90 transition-transform shadow-lg"
      title="Rewind 10s"
    >
      <PlayerIcons.Rewind10 className="w-5 h-5" />
    </button>

    <button
      onClick={(e) => {
        e.stopPropagation();
        onTogglePlay();
        onInteraction();
      }}
      onTouchEnd={(e) => e.stopPropagation()}
      className="pointer-events-auto w-15 h-15 rounded-full bg-indigo-600/90 hover:bg-indigo-500 backdrop-blur-md border border-white/25 text-white flex items-center justify-center active:scale-95 transition-transform shadow-2xl"
      title={isPlaying ? 'Pause' : 'Play'}
    >
      {isPlaying ? <PlayerIcons.Pause className="w-7 h-7" /> : <PlayerIcons.Play className="w-7 h-7 ml-0.5" />}
    </button>

    <button
      onClick={(e) => {
        e.stopPropagation();
        onSkipForward();
        onInteraction();
      }}
      onTouchEnd={(e) => e.stopPropagation()}
      className="pointer-events-auto w-12 h-12 rounded-full bg-black/60 backdrop-blur-md border border-white/15 text-white flex items-center justify-center active:scale-90 transition-transform shadow-lg"
      title="Forward 10s"
    >
      <PlayerIcons.Forward10 className="w-5 h-5" />
    </button>
  </div>
);

export default MobileCenterControls;
