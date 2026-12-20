import React from 'react';

interface SubtitleOverlayProps {
  text: string | null;
  visible: boolean;
  isControlsVisible: boolean;
  size: 'normal' | 'large';
}

const SubtitleOverlay: React.FC<SubtitleOverlayProps> = ({ text, visible, isControlsVisible, size }) => {
  if (!visible || !text) return null;

  return (
    <div
      className={`absolute left-1/2 -translate-x-1/2 pointer-events-none z-30 max-w-[92%] sm:max-w-[85%] text-center px-2 sm:px-4 transition-all duration-200 ${
        isControlsVisible ? 'bottom-26 sm:bottom-24' : 'bottom-6 sm:bottom-12'
      }`}
    >
      <span
        className={`inline-block px-3.5 sm:px-4 py-1 sm:py-1.5 rounded-xl bg-black/85 backdrop-blur-xs text-white font-semibold leading-relaxed tracking-wide shadow-2xl border border-white/10 select-none whitespace-pre-wrap ${
          size === 'large' ? 'text-base sm:text-2xl' : 'text-xs sm:text-lg'
        }`}
        style={{ textShadow: '0 2px 6px rgba(0,0,0,0.9)' }}
      >
        {text}
      </span>
    </div>
  );
};

export default SubtitleOverlay;
