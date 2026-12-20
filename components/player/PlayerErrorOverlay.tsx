import React from 'react';

interface PlayerErrorOverlayProps {
  message: string;
  copiedUrl: boolean;
  onRetry: () => void;
  onCopyLink: () => void;
}

const PlayerErrorOverlay: React.FC<PlayerErrorOverlayProps> = ({
  message,
  copiedUrl,
  onRetry,
  onCopyLink,
}) => (
  <div
    className="absolute inset-0 z-40 flex flex-col items-center justify-center p-6 text-center bg-[#07090e]/95 max-w-md mx-auto my-auto rounded-3xl border border-red-500/20 shadow-2xl"
    onClick={(e) => e.stopPropagation()}
  >
    <div className="w-12 h-12 rounded-2xl bg-red-500/10 text-red-400 flex items-center justify-center mb-4 border border-red-500/20">
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1.75}
          d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
        />
      </svg>
    </div>

    <h3 className="text-base font-bold text-white mb-2">Streaming Playback Error</h3>
    <p className="text-xs text-red-300 mb-5 leading-relaxed">{message}</p>

    <div className="flex flex-wrap items-center justify-center gap-2.5 w-full">
      <button
        onClick={onRetry}
        className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-medium transition-all shadow"
      >
        Retry Playback
      </button>
      <button
        onClick={onCopyLink}
        className="px-4 py-2 bg-emerald-600/80 hover:bg-emerald-600 text-white rounded-xl text-xs font-medium transition-all shadow"
      >
        {copiedUrl ? 'Copied VLC Link!' : 'Open in VLC / MPV'}
      </button>
    </div>
  </div>
);

export default PlayerErrorOverlay;
