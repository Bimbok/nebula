import React from 'react';
import { AudioTrackInfo, SubtitleTrackInfo } from '../../types';
import { PlayerIcons, formatTimestamp } from './PlayerIcons';
import PlayerTimeline from './PlayerTimeline';
import AudioMenu from './AudioMenu';
import SubtitleMenu from './SubtitleMenu';
import SpeedMenu from './SpeedMenu';

interface PlayerControlsBarProps {
  visible: boolean;
  isPlaying: boolean;
  currentTime: number;
  knownTotalDuration: number;
  progressPercent: number;
  bufferedPercent: number;
  serverCachedPercent: number;
  hoverTime: number | null;
  hoverPosition: number;
  volume: number;
  isMuted: boolean;
  showVolumeSlider: boolean;
  activeMenu: 'audio' | 'subtitles' | 'speed' | null;
  audioTracks: AudioTrackInfo[];
  selectedAudioIndex: string;
  audioButtonLabel: string;
  subtitleTracks: SubtitleTrackInfo[];
  selectedSubtitleId: string;
  subtitleButtonLabel: string;
  isProbingTracks: boolean;
  subtitleOffset: number;
  subtitleSize: 'normal' | 'large';
  playbackSpeed: number;
  aspectRatio: string;
  isFullscreen: boolean;
  onContainerClick: () => void;
  onInteraction: () => void;
  onScrubberMouseMove: (e: React.MouseEvent<HTMLDivElement>) => void;
  onScrubberMouseLeave: () => void;
  onSeek: (targetSeconds: number) => void;
  onTogglePlay: () => void;
  onSkipBy: (deltaSeconds: number) => void;
  onToggleMute: () => void;
  onVolumeChange: (vol: number) => void;
  onShowVolumeSlider: (show: boolean) => void;
  onToggleMenu: (menu: 'audio' | 'subtitles' | 'speed') => void;
  onCloseMenu: () => void;
  onSelectAudioTrack: (idx: string) => void;
  onSelectSubtitle: (id: string) => void;
  onUploadSubtitleClick: () => void;
  onSubtitleOffsetChange: (offset: number) => void;
  onSubtitleOffsetReset: () => void;
  onSubtitleSizeChange: (size: 'normal' | 'large') => void;
  onSpeedChange: (speed: number) => void;
  onCycleAspectRatio: () => void;
  onToggleFullscreen: () => void;
}

const PlayerControlsBar: React.FC<PlayerControlsBarProps> = ({
  visible,
  isPlaying,
  currentTime,
  knownTotalDuration,
  progressPercent,
  bufferedPercent,
  serverCachedPercent,
  hoverTime,
  hoverPosition,
  volume,
  isMuted,
  showVolumeSlider,
  activeMenu,
  audioTracks,
  selectedAudioIndex,
  audioButtonLabel,
  subtitleTracks,
  selectedSubtitleId,
  subtitleButtonLabel,
  isProbingTracks,
  subtitleOffset,
  subtitleSize,
  playbackSpeed,
  aspectRatio,
  isFullscreen,
  onContainerClick,
  onInteraction,
  onScrubberMouseMove,
  onScrubberMouseLeave,
  onSeek,
  onTogglePlay,
  onSkipBy,
  onToggleMute,
  onVolumeChange,
  onShowVolumeSlider,
  onToggleMenu,
  onCloseMenu,
  onSelectAudioTrack,
  onSelectSubtitle,
  onUploadSubtitleClick,
  onSubtitleOffsetChange,
  onSubtitleOffsetReset,
  onSubtitleSizeChange,
  onSpeedChange,
  onCycleAspectRatio,
  onToggleFullscreen,
}) => (
  <div
    className={`absolute bottom-0 left-0 right-0 z-30 p-2 sm:p-4 pb-3 sm:pb-5 bg-gradient-to-t from-black/95 via-black/50 to-transparent transition-opacity duration-300 ${
      visible ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
    }`}
    onClick={(e) => {
      e.stopPropagation();
      onContainerClick();
    }}
    onTouchStart={onInteraction}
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
        onMouseMove={onScrubberMouseMove}
        onMouseLeave={onScrubberMouseLeave}
        onSeek={onSeek}
        onInteraction={onInteraction}
      />

      <div className="flex items-center justify-between gap-1 sm:gap-2">
        <div className="flex items-center space-x-1 sm:space-x-1.5 shrink-0 min-w-0">
          <button
            onClick={onTogglePlay}
            className="w-7 h-7 sm:w-9 sm:h-9 rounded-xl bg-white/[0.08] hover:bg-white/[0.16] text-white flex items-center justify-center transition-all active:scale-95 shrink-0"
            title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
          >
            {isPlaying ? (
              <PlayerIcons.Pause className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
            ) : (
              <PlayerIcons.Play className="w-3.5 h-3.5 sm:w-4 sm:h-4 ml-0.5" />
            )}
          </button>

          <button
            onClick={() => onSkipBy(-10)}
            className="hidden min-[420px]:flex sm:flex w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] text-gray-300 hover:text-white items-center justify-center transition-all shrink-0"
            title="Rewind 10s (Left Arrow)"
          >
            <PlayerIcons.Rewind10 className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
          </button>

          <button
            onClick={() => onSkipBy(10)}
            className="hidden min-[420px]:flex sm:flex w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] text-gray-300 hover:text-white items-center justify-center transition-all shrink-0"
            title="Forward 10s (Right Arrow)"
          >
            <PlayerIcons.Forward10 className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
          </button>

          <div
            className="hidden sm:flex relative items-center space-x-1"
            onMouseEnter={() => onShowVolumeSlider(true)}
            onMouseLeave={() => onShowVolumeSlider(false)}
          >
            <button
              onClick={onToggleMute}
              className="w-8 h-8 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] text-gray-300 hover:text-white flex items-center justify-center transition-colors"
              title="Mute / Unmute (M)"
            >
              {isMuted || volume === 0 ? (
                <PlayerIcons.VolumeMute className="w-4 h-4 text-red-400" />
              ) : (
                <PlayerIcons.VolumeHigh className="w-4 h-4" />
              )}
            </button>

            <div
              className={`transition-all duration-200 overflow-hidden flex items-center ${
                showVolumeSlider ? 'w-20 opacity-100 mr-2' : 'w-0 opacity-0'
              }`}
            >
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={isMuted ? 0 : volume}
                onChange={(e) => onVolumeChange(parseFloat(e.target.value))}
                className="volume-slider w-full"
              />
            </div>
          </div>

          <div className="font-mono text-[10px] sm:text-xs text-gray-300 flex items-center space-x-1 pl-1 select-none whitespace-nowrap">
            <span className="text-white font-medium">{formatTimestamp(currentTime)}</span>
            <span className="text-gray-500">/</span>
            <span className="text-gray-400">
              {knownTotalDuration > 0
                ? formatTimestamp(knownTotalDuration)
                : isProbingTracks
                ? '...'
                : '--:--'}
            </span>
          </div>
        </div>

        <div className="flex items-center space-x-1 sm:space-x-1.5 shrink-0">
          <AudioMenu
            isOpen={activeMenu === 'audio'}
            onToggle={() => onToggleMenu('audio')}
            audioTracks={audioTracks}
            selectedAudioIndex={selectedAudioIndex}
            audioButtonLabel={audioButtonLabel}
            isProbingTracks={isProbingTracks}
            onSelectTrack={onSelectAudioTrack}
            onCloseMenu={onCloseMenu}
          />

          <SubtitleMenu
            isOpen={activeMenu === 'subtitles'}
            onToggle={() => onToggleMenu('subtitles')}
            subtitleTracks={subtitleTracks}
            selectedSubtitleId={selectedSubtitleId}
            subtitleButtonLabel={subtitleButtonLabel}
            isProbingTracks={isProbingTracks}
            subtitleOffset={subtitleOffset}
            subtitleSize={subtitleSize}
            onSelectSubtitle={onSelectSubtitle}
            onUploadClick={onUploadSubtitleClick}
            onOffsetChange={onSubtitleOffsetChange}
            onOffsetReset={onSubtitleOffsetReset}
            onSizeChange={onSubtitleSizeChange}
            onCloseMenu={onCloseMenu}
          />

          <SpeedMenu
            isOpen={activeMenu === 'speed'}
            onToggle={() => onToggleMenu('speed')}
            playbackSpeed={playbackSpeed}
            onSpeedChange={onSpeedChange}
          />

          <button
            onClick={onCycleAspectRatio}
            className="w-7 h-7 sm:w-auto sm:h-8 px-0 sm:px-2.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.06] text-gray-300 hover:text-white text-[11px] sm:text-xs font-medium flex items-center justify-center transition-colors shrink-0"
            title="Cycle Aspect Ratio (C or A)"
          >
            <PlayerIcons.Aspect className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span className="hidden lg:inline capitalize ml-1">{aspectRatio}</span>
          </button>

          <button
            onClick={onToggleFullscreen}
            className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.06] text-gray-300 hover:text-white flex items-center justify-center transition-colors shrink-0"
            title="Toggle Fullscreen (F)"
          >
            {isFullscreen ? (
              <PlayerIcons.ExitFullscreen className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
            ) : (
              <PlayerIcons.Fullscreen className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
            )}
          </button>
        </div>
      </div>
    </div>
  </div>
);

export default PlayerControlsBar;
