import React from 'react';

interface ViewModeToggleProps {
  viewMode: 'library' | 'folders';
  videoCount: number;
  onChange: (mode: 'library' | 'folders') => void;
}

const ViewModeToggle: React.FC<ViewModeToggleProps> = ({ viewMode, videoCount, onChange }) => (
  <div className="flex items-center justify-between">
    <div className="inline-flex items-center p-1 rounded-2xl bg-[#0a0d16]/80 border border-white/[0.08] backdrop-blur-md shadow-lg">
      <button
        onClick={() => onChange('library')}
        className={`flex items-center space-x-2 px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-all duration-200 ${
          viewMode === 'library'
            ? 'bg-gradient-to-r from-indigo-600 to-indigo-500 text-white shadow-[0_0_15px_rgba(99,102,241,0.4)] border border-indigo-400/30'
            : 'text-gray-400 hover:text-white hover:bg-white/[0.04]'
        }`}
      >
        <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <rect x="3" y="3" width="7" height="7" rx="1.5" />
          <rect x="14" y="3" width="7" height="7" rx="1.5" />
          <rect x="14" y="14" width="7" height="7" rx="1.5" />
          <rect x="3" y="14" width="7" height="7" rx="1.5" />
        </svg>
        <span>All Media</span>
        <span
          className={`text-[10px] font-mono px-1.5 py-0.5 rounded-full ${
            viewMode === 'library' ? 'bg-white/20 text-white' : 'bg-white/[0.06] text-gray-400'
          }`}
        >
          {videoCount}
        </span>
      </button>

      <button
        onClick={() => onChange('folders')}
        className={`flex items-center space-x-2 px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-all duration-200 ${
          viewMode === 'folders'
            ? 'bg-gradient-to-r from-indigo-600 to-indigo-500 text-white shadow-[0_0_15px_rgba(99,102,241,0.4)] border border-indigo-400/30'
            : 'text-gray-400 hover:text-white hover:bg-white/[0.04]'
        }`}
      >
        <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor">
          <path d="M19.5 21a3 3 0 0 0 3-3v-4.5a3 3 0 0 0-3-3h-1.5V9a3 3 0 0 0-3-3h-3.379a3 3 0 0 1-2.121-.879L8.379 3.879A3 3 0 0 0 6.257 3H4.5A3 3 0 0 0 1.5 6v12a3 3 0 0 0 3 3h15Z" />
        </svg>
        <span>Folder View</span>
      </button>
    </div>

    <div className="hidden sm:flex items-center space-x-2 text-xs font-mono text-gray-400">
      <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
      <span>{viewMode === 'folders' ? 'Google Drive Directory' : 'Smart Library'}</span>
    </div>
  </div>
);

export default ViewModeToggle;
