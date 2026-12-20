import React from 'react';
import { PlayerIcons } from './PlayerIcons';

interface HotkeysModalProps {
  onClose: () => void;
}

const HOTKEYS = [
  { key: 'Space', desc: 'Play / Pause' },
  { key: '← / →', desc: 'Rewind / Forward 10s' },
  { key: '↑ / ↓', desc: 'Volume Up / Down' },
  { key: 'M', desc: 'Mute / Unmute' },
  { key: 'F', desc: 'Toggle Fullscreen' },
  { key: 'C or A', desc: 'Cycle Aspect Ratio' },
  { key: 'Esc', desc: 'Close Menu / Exit Fullscreen' },
  { key: '?', desc: 'Toggle Shortcuts Help' },
];

const HotkeysModal: React.FC<HotkeysModalProps> = ({ onClose }) => (
  <div
    className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 animate-pop-in"
    onClick={onClose}
  >
    <div
      className="glass-card rounded-2xl max-w-sm w-full p-5 sm:p-6 shadow-2xl relative border border-white/10"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between mb-4 pb-2 border-b border-white/[0.08]">
        <h3 className="text-sm font-semibold text-white flex items-center space-x-2">
          <PlayerIcons.Keyboard className="w-4 h-4 text-indigo-400" />
          <span>Keyboard Shortcuts</span>
        </h3>
        <button
          onClick={onClose}
          className="w-7 h-7 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-gray-400 hover:text-white flex items-center justify-center transition-colors text-xs"
        >
          ✕
        </button>
      </div>

      <div className="space-y-2 text-xs">
        {HOTKEYS.map((item, i) => (
          <div key={i} className="flex items-center justify-between py-1.5 border-b border-white/[0.04] text-gray-300">
            <span className="text-gray-400">{item.desc}</span>
            <kbd className="px-2 py-0.5 bg-white/[0.08] border border-white/10 rounded-lg font-mono text-[11px] text-white shadow-sm">
              {item.key}
            </kbd>
          </div>
        ))}
      </div>
    </div>
  </div>
);

export default HotkeysModal;
