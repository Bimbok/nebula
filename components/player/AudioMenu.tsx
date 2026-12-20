import React from 'react';
import { AudioTrackInfo } from '../../types';
import { PlayerIcons } from './PlayerIcons';

interface AudioMenuProps {
  isOpen: boolean;
  onToggle: () => void;
  audioTracks: AudioTrackInfo[];
  selectedAudioIndex: string;
  audioButtonLabel: string;
  isProbingTracks: boolean;
  onSelectTrack: (trackId: string) => void;
  onCloseMenu: () => void;
}

const AudioMenu: React.FC<AudioMenuProps> = ({
  isOpen,
  onToggle,
  audioTracks,
  selectedAudioIndex,
  audioButtonLabel,
  isProbingTracks,
  onSelectTrack,
  onCloseMenu,
}) => (
  <div className="relative">
    <button
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      className={`h-7 sm:h-8 w-7 sm:w-auto px-0 sm:px-2.5 rounded-xl border text-[11px] sm:text-xs font-medium flex items-center justify-center space-x-1.5 transition-colors ${
        isOpen
          ? 'bg-indigo-600/30 text-white border-indigo-500/50 shadow-[0_0_12px_rgba(99,102,241,0.3)]'
          : 'bg-white/[0.04] hover:bg-white/[0.08] border-white/[0.06] text-gray-300 hover:text-white'
      }`}
      title="Audio Tracks"
    >
      <PlayerIcons.Audio className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
      <span className="hidden md:inline max-w-[110px] truncate">{audioButtonLabel}</span>
      <PlayerIcons.ChevronUp
        className={`w-3 h-3 text-gray-400 transition-transform hidden sm:inline ${isOpen ? 'rotate-180' : ''}`}
      />
    </button>

    {isOpen && (
      <div
        className="absolute bottom-full right-0 mb-3 w-64 max-w-[calc(100vw-24px)] max-h-72 overflow-y-auto glass-panel rounded-2xl p-2.5 shadow-2xl z-50 animate-pop-in border border-white/10"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-2.5 py-1.5 mb-1.5 border-b border-white/[0.08]">
          <span className="text-xs font-semibold text-white tracking-wide flex items-center space-x-1.5">
            <PlayerIcons.Audio className="w-3.5 h-3.5 text-indigo-400" />
            <span>Audio Tracks</span>
          </span>
          <span className="text-[10px] text-gray-400 font-mono">
            {audioTracks.length > 0 ? `${audioTracks.length} tracks` : ''}
          </span>
        </div>

        <div className="space-y-1">
          {audioTracks.length > 0 ? (
            audioTracks.map((track) => {
              const isSelected = selectedAudioIndex === track.id.toString();
              return (
                <button
                  key={track.id}
                  onClick={() => {
                    onSelectTrack(track.id.toString());
                    onCloseMenu();
                  }}
                  className={`w-full text-left px-2.5 py-2 rounded-xl text-xs flex items-center justify-between transition-colors ${
                    isSelected
                      ? 'bg-indigo-600/30 text-white border border-indigo-500/40 font-medium'
                      : 'text-gray-300 hover:bg-white/[0.06] hover:text-white'
                  }`}
                >
                  <div className="flex items-center space-x-2 truncate min-w-0 pr-2">
                    <div
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        isSelected ? 'bg-indigo-400 shadow-[0_0_8px_rgba(99,102,241,1)]' : 'bg-transparent'
                      }`}
                    />
                    <span className="truncate">{track.label}</span>
                  </div>
                  {track.codec && (
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/[0.08] text-gray-400 shrink-0 uppercase">
                      {track.codec}
                    </span>
                  )}
                </button>
              );
            })
          ) : (
            <div className="text-center py-4 text-xs text-gray-400">
              {isProbingTracks ? 'Detecting audio streams...' : 'Default Audio Track'}
            </div>
          )}
        </div>
      </div>
    )}
  </div>
);

export default AudioMenu;
