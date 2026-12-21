import React from 'react';
import { BreadcrumbItem } from '../../types';

interface FolderBreadcrumbsProps {
  breadcrumbs: BreadcrumbItem[];
  isRoot: boolean;
  onNavigateUp: () => void;
  onNavigateTo: (crumb: BreadcrumbItem, index: number) => void;
}

export const ArrowUpIcon: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
    <path d="M12 19V5M5 12l7-7 7 7" />
  </svg>
);

export const ChevronRightIcon: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
    <polyline points="9 18 15 12 9 6" />
  </svg>
);

export const FolderOpenIcon: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" {...props}>
    <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" />
    <path d="M2 10h20" />
  </svg>
);

const FolderBreadcrumbs: React.FC<FolderBreadcrumbsProps> = ({
  breadcrumbs,
  isRoot,
  onNavigateUp,
  onNavigateTo,
}) => (
  <div className="flex items-center space-x-1.5 overflow-x-auto no-scrollbar py-1 text-xs">
    {!isRoot && (
      <button
        onClick={onNavigateUp}
        className="w-8 h-8 rounded-xl bg-white/[0.04] hover:bg-white/[0.09] text-gray-300 hover:text-white border border-white/[0.08] flex items-center justify-center transition-all shrink-0 mr-1 shadow-sm"
        title="Up one folder"
      >
        <ArrowUpIcon className="w-4 h-4 text-indigo-400" />
      </button>
    )}

    {breadcrumbs.map((crumb, index) => {
      const isLast = index === breadcrumbs.length - 1;
      const isCrumbRoot = crumb.id === 'root';
      return (
        <React.Fragment key={crumb.id}>
          {index > 0 && <ChevronRightIcon className="w-3.5 h-3.5 text-gray-600 shrink-0" />}
          <button
            onClick={() => onNavigateTo(crumb, index)}
            className={`flex items-center space-x-1.5 px-2.5 py-1.5 rounded-xl transition-all duration-200 shrink-0 font-medium ${
              isLast
                ? 'bg-gradient-to-r from-indigo-600/30 to-indigo-500/20 text-white border border-indigo-500/40 shadow-[0_0_12px_rgba(99,102,241,0.25)]'
                : 'text-gray-400 hover:text-white hover:bg-white/[0.05]'
            }`}
          >
            {!isCrumbRoot && <FolderOpenIcon className="w-3.5 h-3.5 text-indigo-400 shrink-0" />}
            <span className="truncate max-w-[140px] sm:max-w-[200px]">{crumb.name}</span>
          </button>
        </React.Fragment>
      );
    })}
  </div>
);

export default FolderBreadcrumbs;
