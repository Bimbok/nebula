import React from 'react';
import { SubtitleTrackInfo } from '../../types';
import { PlayerIcons } from './PlayerIcons';

interface SubtitleMenuProps {
  isOpen: boolean;
  onToggle: () => void;
  subtitleTracks: SubtitleTrackInfo[];
  selectedSubtitleId: string;
  subtitleButtonLabel: string;
  isProbingTracks: boolean;
  subtitleOffset: number;
  subtitleSize: 'normal' | 'large';
  onSelectSubtitle: (subId: string) => void;
  onUploadClick: () => void;
  onOffsetChange: (updater: (prev: number) => number) => void;
  onOffsetReset: () => void;
  onSizeChange: (size: 'normal' | 'large') => void;
  onCloseMenu: () => void;
}

const SubtitleMenu: React.FC<SubtitleMenuProps> = ({
  isOpen,
  onToggle,
  subtitleTracks,
  selectedSubtitleId,
  subtitleButtonLabel,
  isProbingTracks,
  subtitleOffset,
  subtitleSize,
  onSelectSubtitle,
  onUploadClick,
  onOffsetChange,
  onOffsetReset,
  onSizeChange,
  onCloseMenu,
}) => (
  <div className="relative">
    <button
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      className={`h-7 sm:h-8 w-7 sm:w-auto px-0 sm:px-2.5 rounded-xl border text-[11px] sm:text-xs font-medium relative flex items-center justify-center space-x-1.5 transition-colors ${
        isOpen
          ? 'bg-emerald-600/30 text-white border-emerald-500/50 shadow-[0_0_12px_rgba(52,211,153,0.3)]'
          : selectedSubtitleId !== 'off'
          ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
          : 'bg-white/[0.04] hover:bg-white/[0.08] border-white/[0.06] text-gray-300 hover:text-white'
      }`}
      title="Subtitles & Captions"
    >
      <PlayerIcons.Subtitle className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
      <span className="hidden md:inline max-w-[100px] truncate">{subtitleButtonLabel}</span>
      {selectedSubtitleId !== 'off' && (
        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,1)] shrink-0 sm:hidden absolute top-1 right-1" />
      )}
      <PlayerIcons.ChevronUp
        className={`w-3 h-3 text-gray-400 transition-transform hidden sm:inline ${isOpen ? 'rotate-180' : ''}`}
      />
    </button>

    {isOpen && (
      <div
        className="absolute bottom-full right-0 mb-3 w-72 max-w-[calc(100vw-24px)] max-h-88 overflow-y-auto glass-panel rounded-2xl p-2.5 shadow-2xl z-50 animate-pop-in border border-white/10"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-2.5 py-1.5 mb-1.5 border-b border-white/[0.08]">
          <span className="text-xs font-semibold text-white tracking-wide flex items-center space-x-1.5">
            <PlayerIcons.Subtitle className="w-3.5 h-3.5 text-emerald-400" />
            <span>Subtitles</span>
          </span>
          <button
            onClick={onUploadClick}
            className="text-[10px] text-emerald-300 hover:text-white font-medium flex items-center space-x-1 px-2 py-0.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/30 transition-colors"
          >
            <PlayerIcons.Upload className="w-3 h-3" />
            <span>Upload</span>
          </button>
        </div>

        <button
          onClick={() => {
            onSelectSubtitle('off');
            onCloseMenu();
          }}
          className={`w-full text-left px-2.5 py-2 rounded-xl text-xs flex items-center justify-between transition-colors mb-1 ${
            selectedSubtitleId === 'off'
              ? 'bg-emerald-600/30 text-white border border-emerald-500/40 font-medium'
              : 'text-gray-300 hover:bg-white/[0.06] hover:text-white'
          }`}
        >
          <div className="flex items-center space-x-2">
            <div
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                selectedSubtitleId === 'off' ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,1)]' : 'bg-transparent'
              }`}
            />
            <span>Subtitles Off</span>
          </div>
          {selectedSubtitleId === 'off' && <PlayerIcons.Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
        </button>

        <div className="space-y-1 max-h-40 overflow-y-auto pr-1">
          {subtitleTracks.length > 0 ? (
            subtitleTracks.map((sub) => {
              const isSelected = selectedSubtitleId === sub.id.toString();
              return (
                <button
                  key={sub.id}
                  onClick={() => {
                    onSelectSubtitle(sub.id.toString());
                    onCloseMenu();
                  }}
                  className={`w-full text-left px-2.5 py-1.5 rounded-xl text-xs flex items-center justify-between transition-colors ${
                    isSelected
                      ? 'bg-emerald-600/30 text-white border border-emerald-500/40 font-medium'
                      : 'text-gray-300 hover:bg-white/[0.06] hover:text-white'
                  }`}
                >
                  <div className="flex items-center space-x-2 truncate min-w-0 pr-2">
                    <div
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        isSelected ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,1)]' : 'bg-transparent'
                      }`}
                    />
                    <span className="truncate">{sub.label}</span>
                  </div>
                  {isSelected && <PlayerIcons.Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
                </button>
              );
            })
          ) : (
            <div className="text-center py-3 text-xs text-gray-400">
              {isProbingTracks ? 'Detecting subtitle tracks...' : 'No embedded subtitles found'}
            </div>
          )}
        </div>

        {selectedSubtitleId !== 'off' && (
          <div className="pt-2 mt-2 border-t border-white/[0.08] space-y-2">
            <div className="flex items-center justify-between text-[11px] text-gray-400 px-1">
              <span>Timing Sync:</span>
              <span className="font-mono text-emerald-300 font-semibold">
                {subtitleOffset === 0 ? '0.0s (In Sync)' : `${subtitleOffset > 0 ? '+' : ''}${subtitleOffset.toFixed(1)}s`}
              </span>
            </div>
            <div className="flex items-center space-x-1.5">
              <button
                onClick={() => onOffsetChange((prev) => Math.max(-10, Math.round((prev - 0.5) * 10) / 10))}
                className="flex-1 py-1 px-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-xs text-gray-300 hover:text-white transition-colors font-mono"
                title="Earlier 0.5s"
              >
                −0.5s
              </button>
              <button
                onClick={onOffsetReset}
                disabled={subtitleOffset === 0}
                className="px-2.5 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] disabled:opacity-40 border border-white/[0.08] text-xs text-gray-300 hover:text-white transition-colors font-mono"
                title="Reset to 0.0s"
              >
                Reset
              </button>
              <button
                onClick={() => onOffsetChange((prev) => Math.min(10, Math.round((prev + 0.5) * 10) / 10))}
                className="flex-1 py-1 px-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-xs text-gray-300 hover:text-white transition-colors font-mono"
                title="Later 0.5s"
              >
                +0.5s
              </button>
            </div>

            <div className="flex items-center justify-between pt-1 px-1">
              <span className="text-[11px] text-gray-400">Size:</span>
              <div className="flex items-center space-x-1 bg-white/[0.05] p-0.5 rounded-lg border border-white/[0.08]">
                <button
                  onClick={() => onSizeChange('normal')}
                  className={`px-2 py-0.5 rounded text-[11px] transition-colors ${
                    subtitleSize === 'normal'
                      ? 'bg-emerald-600 text-white font-medium shadow'
                      : 'text-gray-400 hover:text-gray-200'
                  }`}
                >
                  Normal
                </button>
                <button
                  onClick={() => onSizeChange('large')}
                  className={`px-2 py-0.5 rounded text-[11px] transition-colors ${
                    subtitleSize === 'large'
                      ? 'bg-emerald-600 text-white font-medium shadow'
                      : 'text-gray-400 hover:text-gray-200'
                  }`}
                >
                  Large
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    )}
  </div>
);

export default SubtitleMenu;
