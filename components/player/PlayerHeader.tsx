import React from 'react';
import { GoogleDriveFile } from '../../types';
import { ParsedMediaTitle } from '../../services/mediaTitleParser';
import { PlayerIcons } from './PlayerIcons';
import ResolutionBadge from '../common/ResolutionBadge';

interface PlayerHeaderProps {
  video: GoogleDriveFile;
  parsedMedia: ParsedMediaTitle;
  visible: boolean;
  copiedUrl: boolean;
  onClose: () => void;
  onOpenHotkeys: () => void;
  onCopyLink: () => void;
  onHeaderClick: () => void;
}

const PlayerHeader: React.FC<PlayerHeaderProps> = ({
  video,
  parsedMedia,
  visible,
  copiedUrl,
  onClose,
  onOpenHotkeys,
  onCopyLink,
  onHeaderClick,
}) => (
  <div
    onClick={(e) => {
      e.stopPropagation();
      onHeaderClick();
    }}
    className={`absolute top-0 left-0 right-0 z-30 px-3 sm:px-6 py-3 sm:py-4 flex items-center justify-between bg-gradient-to-b from-black/90 via-black/50 to-transparent transition-opacity duration-300 ${
      visible ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
    }`}
  >
    <div className="flex items-center space-x-2.5 sm:space-x-3.5 overflow-hidden mr-2 sm:mr-4 min-w-0">
      <button
        onClick={onClose}
        className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-gray-300 hover:text-white flex items-center justify-center transition-all shrink-0 active:scale-95 shadow-sm"
        title="Back to Library (Esc)"
      >
        <PlayerIcons.Back className="w-4 h-4" />
      </button>

      <div className="min-w-0">
        <h2
          className="text-xs sm:text-sm font-semibold text-white tracking-tight truncate drop-shadow max-w-[180px] sm:max-w-md"
          title={video.name}
        >
          {parsedMedia.cleanTitle}
        </h2>
        <div className="flex items-center space-x-1.5 sm:space-x-2 text-[10px] text-gray-400 mt-0.5 font-mono">
          {parsedMedia.isEpisode ? (
            <span className="text-cyan-400 font-semibold shrink-0">{parsedMedia.displayState}</span>
          ) : parsedMedia.year ? (
            <span className="text-gray-400 shrink-0">{parsedMedia.year}</span>
          ) : null}
          <ResolutionBadge height={video.videoMediaMetadata?.height} variant="inline" />
          <span className="hidden sm:inline text-gray-500">•</span>
          <span className="hidden sm:inline-flex items-center space-x-1 text-emerald-400">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
            <span>Direct Stream</span>
          </span>
        </div>
      </div>
    </div>

    <div className="flex items-center space-x-1.5 sm:space-x-2 shrink-0">
      <button
        onClick={onOpenHotkeys}
        title="Keyboard Shortcuts (?)"
        className="hidden sm:flex w-8 h-8 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.06] text-gray-300 hover:text-white items-center justify-center transition-colors"
      >
        <PlayerIcons.Keyboard className="w-4 h-4" />
      </button>

      <button
        onClick={onCopyLink}
        title="Copy stream URL for VLC or MPV"
        className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.06] text-gray-300 hover:text-white text-xs font-medium transition-colors flex items-center space-x-1 sm:space-x-1.5"
      >
        {copiedUrl ? (
          <>
            <PlayerIcons.Check className="w-3.5 h-3.5 text-emerald-400" />
            <span className="text-emerald-400 text-[11px] sm:text-xs">Copied!</span>
          </>
        ) : (
          <>
            <PlayerIcons.Copy className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">VLC / MPV Link</span>
          </>
        )}
      </button>

      <button
        onClick={onClose}
        className="hidden sm:flex w-8 h-8 rounded-xl bg-white/[0.05] hover:bg-red-500/20 hover:text-red-400 border border-white/[0.06] text-gray-300 items-center justify-center transition-colors"
        title="Close Player (Esc)"
      >
        <PlayerIcons.Close className="w-4 h-4" />
      </button>
    </div>
  </div>
);

export default PlayerHeader;
