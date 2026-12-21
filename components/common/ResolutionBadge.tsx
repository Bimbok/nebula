import React from 'react';
import { getResolutionInfo } from '../../utils/mediaFormat';

interface ResolutionBadgeProps {
  height?: number;
  variant?: 'overlay' | 'inline';
  className?: string;
}

const ResolutionBadge: React.FC<ResolutionBadgeProps> = ({
  height,
  variant = 'inline',
  className = '',
}) => {
  const info = getResolutionInfo(height);
  if (!info) return null;

  const colorClasses =
    info.tier === '4k'
      ? variant === 'overlay'
        ? 'bg-amber-500/20 text-amber-300 border-amber-500/40 shadow-[0_0_10px_rgba(245,158,11,0.25)]'
        : 'bg-amber-500/15 text-amber-300 border-amber-500/30 shadow-[0_0_8px_rgba(245,158,11,0.2)]'
      : info.tier === '1080p'
      ? variant === 'overlay'
        ? 'bg-indigo-500/20 text-indigo-300 border-indigo-500/35 shadow-[0_0_8px_rgba(99,102,241,0.2)]'
        : 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30 shadow-[0_0_8px_rgba(6,182,212,0.2)]'
      : variant === 'overlay'
      ? 'bg-black/60 text-gray-300 border-white/15'
      : 'bg-white/[0.08] text-gray-300 border-white/[0.05]';

  const sizeClasses =
    variant === 'overlay'
      ? 'backdrop-blur-md text-[10px] font-mono font-bold px-2 py-0.5 rounded-md shadow-sm border'
      : 'px-1.5 py-0.5 rounded border text-[10px] font-bold shrink-0';

  return <span className={`${sizeClasses} ${colorClasses} ${className}`}>{info.label}</span>;
};

export default ResolutionBadge;
