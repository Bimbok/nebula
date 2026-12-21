import React from 'react';
import MascotLogo from '../MascotLogo';

interface EmptyStateProps {
  title: string;
  description: string;
  action?: React.ReactNode;
  className?: string;
}

const EmptyState: React.FC<EmptyStateProps> = ({
  title,
  description,
  action,
  className = 'py-24',
}) => (
  <div className={`text-center px-4 ${className}`}>
    <div className="max-w-md mx-auto glass-panel p-8 rounded-3xl border border-white/10 shadow-2xl relative overflow-hidden">
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-48 h-20 bg-indigo-500/20 blur-3xl rounded-full pointer-events-none" />
      <div className="mb-4 flex justify-center transform hover:scale-105 transition-transform duration-300">
        <MascotLogo size="lg" animated showBadge />
      </div>
      <h3 className="text-base font-bold text-white mb-1.5 tracking-tight">{title}</h3>
      <p className={`text-xs text-gray-400 max-w-sm mx-auto leading-relaxed ${action ? 'mb-5' : ''}`}>
        {description}
      </p>
      {action}
    </div>
  </div>
);

export default EmptyState;
