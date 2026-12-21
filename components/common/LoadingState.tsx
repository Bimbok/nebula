import React from 'react';
import MascotLogo from '../MascotLogo';
import Loader from '../Loader';

interface LoadingStateProps {
  message: string;
  mascotSize?: 'lg' | 'xl';
  heightClass?: string;
}

const LoadingState: React.FC<LoadingStateProps> = ({
  message,
  mascotSize = 'xl',
  heightClass = 'h-80',
}) => (
  <div className={`flex flex-col justify-center items-center ${heightClass} space-y-4`}>
    <MascotLogo size={mascotSize} animated showBadge />
    <div className="flex items-center space-x-2 text-indigo-400">
      <Loader size="sm" />
      <p className="text-xs font-medium text-gray-300 font-mono tracking-wide">{message}</p>
    </div>
  </div>
);

export default LoadingState;
