import React from 'react';
import { GoogleDriveFolder } from '../../types';
import { ChevronRightIcon } from './FolderBreadcrumbs';

interface FolderCardProps {
  folder: GoogleDriveFolder;
  onOpen: (folder: GoogleDriveFolder) => void;
}

const FolderIcon: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
    <path d="M19.5 21a3 3 0 0 0 3-3v-4.5a3 3 0 0 0-3-3h-1.5V9a3 3 0 0 0-3-3h-3.379a3 3 0 0 1-2.121-.879L8.379 3.879A3 3 0 0 0 6.257 3H4.5A3 3 0 0 0 1.5 6v12a3 3 0 0 0 3 3h15Z" />
  </svg>
);

const FolderCard: React.FC<FolderCardProps> = ({ folder, onOpen }) => (
  <button
    onClick={() => onOpen(folder)}
    className="w-full text-left glass-card hover:bg-white/[0.08] border border-white/[0.08] hover:border-indigo-500/50 rounded-2xl p-3 sm:p-3.5 transition-all duration-200 cursor-pointer group flex items-center justify-between shadow-md hover:shadow-[0_0_20px_rgba(99,102,241,0.22)] hover:scale-[1.01]"
  >
    <div className="flex items-center space-x-3 min-w-0 pr-2">
      <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-500/20 to-cyan-500/10 border border-indigo-500/30 flex items-center justify-center shrink-0 group-hover:scale-105 group-hover:border-indigo-400/60 transition-transform">
        <FolderIcon className="w-5 h-5 text-indigo-400 group-hover:text-cyan-300 transition-colors" />
      </div>
      <div className="min-w-0">
        <p
          className="text-xs sm:text-sm font-semibold text-gray-200 group-hover:text-white truncate"
          title={folder.name}
        >
          {folder.name}
        </p>
        <div className="flex items-center space-x-1.5 mt-0.5">
          {folder.isSharedDrive && (
            <span className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-cyan-500/20 border border-cyan-500/30 text-cyan-300">
              Shared Drive
            </span>
          )}
          {folder.isSharedWithMe && (
            <span className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-indigo-500/20 border border-indigo-500/30 text-indigo-300">
              Shared
            </span>
          )}
          {folder.isShortcut && (
            <span className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-purple-500/20 border border-purple-500/30 text-purple-300">
              Shortcut
            </span>
          )}
          {!folder.isSharedDrive && !folder.isSharedWithMe && !folder.isShortcut && (
            <span className="text-[10px] text-gray-500 font-mono">Folder</span>
          )}
        </div>
      </div>
    </div>
    <ChevronRightIcon className="w-4 h-4 text-gray-600 group-hover:text-indigo-400 group-hover:translate-x-0.5 transition-all shrink-0" />
  </button>
);

export default FolderCard;
