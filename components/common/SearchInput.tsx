import React from 'react';

interface SearchInputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  compact?: boolean;
  className?: string;
}

const SearchInput: React.FC<SearchInputProps> = ({
  value,
  onChange,
  placeholder,
  compact = false,
  className = '',
}) => (
  <div className={`relative ${className}`}>
    <span
      className={`absolute inset-y-0 left-0 flex items-center pointer-events-none text-indigo-400 ${
        compact ? 'pl-3' : 'pl-3.5'
      }`}
    >
      <svg className={compact ? 'w-3.5 h-3.5' : 'w-4 h-4'} fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <circle cx="11" cy="11" r="7" strokeWidth="1.75" />
        <line x1="21" y1="21" x2="16.65" y2="16.65" strokeWidth="1.75" strokeLinecap="round" />
      </svg>
    </span>
    <input
      type="text"
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={`w-full rounded-xl text-gray-100 placeholder-gray-500 focus:outline-none transition-all duration-200 ${
        compact
          ? 'pl-9 pr-8 py-2 bg-[#07090f]/80 border border-white/[0.06] focus:border-indigo-500/60 text-xs focus:ring-1 focus:ring-indigo-500/20'
          : 'pl-10 pr-9 py-2.5 bg-[#07090f]/90 border border-white/[0.08] focus:border-indigo-500/60 text-xs sm:text-sm focus:ring-2 focus:ring-indigo-500/20'
      }`}
    />
    {value && (
      <button
        onClick={() => onChange('')}
        className="absolute inset-y-0 right-0 pr-3 flex items-center text-gray-500 hover:text-white text-xs transition-colors"
        aria-label="Clear search"
      >
        ✕
      </button>
    )}
  </div>
);

export default SearchInput;
