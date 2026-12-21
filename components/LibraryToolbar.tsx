import React from 'react';
import SearchInput from './common/SearchInput';

export interface LibraryStats {
  sizeStr: string;
  uhdCount: number;
  fhdCount: number;
  episodeCount: number;
  movieCount: number;
}

interface LibraryToolbarProps {
  searchQuery: string;
  onSearchChange: (q: string) => void;
  sortBy: 'date' | 'name' | 'size';
  onSortChange: (s: 'date' | 'name' | 'size') => void;
  filterCategory: 'all' | '4k' | '1080p' | 'episodes' | 'movies';
  onFilterChange: (c: 'all' | '4k' | '1080p' | 'episodes' | 'movies') => void;
  totalVideos: number;
  filteredCount: number;
  stats: LibraryStats;
  onRefresh: () => void;
}

const LibraryToolbar: React.FC<LibraryToolbarProps> = ({
  searchQuery,
  onSearchChange,
  sortBy,
  onSortChange,
  filterCategory,
  onFilterChange,
  totalVideos,
  filteredCount,
  stats,
  onRefresh,
}) => {
  const categories = [
    { key: 'all' as const, label: 'All Titles', count: totalVideos },
    ...(stats.uhdCount > 0 ? [{ key: '4k' as const, label: '4K Ultra HD', count: stats.uhdCount }] : []),
    ...(stats.fhdCount > 0 ? [{ key: '1080p' as const, label: '1080p Full HD', count: stats.fhdCount }] : []),
    ...(stats.episodeCount > 0 ? [{ key: 'episodes' as const, label: 'Series', count: stats.episodeCount }] : []),
    ...(stats.movieCount > 0 ? [{ key: 'movies' as const, label: 'Movies', count: stats.movieCount }] : []),
  ];

  return (
    <div className="glass-panel p-3.5 sm:p-4 rounded-3xl space-y-3.5 border border-white/10 shadow-2xl">
      <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
        <SearchInput
          value={searchQuery}
          onChange={onSearchChange}
          placeholder="Search movies, series, episodes..."
          className="flex-1 max-w-lg"
        />

        <div className="flex items-center justify-between sm:justify-end space-x-2 text-xs">
          <div className="flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-white/[0.035] border border-white/[0.06] text-gray-400 font-mono text-[11px]">
            <span className="text-gray-200 font-semibold">{filteredCount}</span>
            <span>titles</span>
            {stats.sizeStr && (
              <>
                <span className="text-gray-600">•</span>
                <span>{stats.sizeStr}</span>
              </>
            )}
          </div>

          <select
            value={sortBy}
            onChange={(e) => onSortChange(e.target.value as 'date' | 'name' | 'size')}
            className="bg-[#07090f]/90 border border-white/[0.08] text-gray-300 rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-indigo-500/50 transition-colors"
          >
            <option value="date">Recently Added</option>
            <option value="name">Name (A-Z)</option>
            <option value="size">File Size (Largest)</option>
          </select>

          <button
            onClick={onRefresh}
            title="Refresh library from Google Drive"
            className="p-2.5 bg-white/[0.04] hover:bg-white/[0.08] text-gray-300 hover:text-white rounded-xl border border-white/[0.08] transition-all flex items-center justify-center group"
          >
            <svg className="w-3.5 h-3.5 transition-transform group-hover:rotate-180 duration-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
          </button>
        </div>
      </div>

      <div className="flex items-center space-x-2 overflow-x-auto pb-1 no-scrollbar text-xs pt-0.5 border-t border-white/[0.04]">
        {categories.map((cat) => (
          <button
            key={cat.key}
            onClick={() => onFilterChange(cat.key)}
            className={`px-3 py-1.5 rounded-xl font-medium text-xs transition-all duration-200 shrink-0 flex items-center space-x-1.5 ${
              filterCategory === cat.key
                ? 'bg-gradient-to-r from-indigo-600 to-indigo-500 text-white shadow-[0_0_15px_rgba(99,102,241,0.45)] border border-indigo-400/30'
                : 'bg-white/[0.035] hover:bg-white/[0.07] text-gray-400 hover:text-white border border-white/[0.06]'
            }`}
          >
            <span>{cat.label}</span>
            <span
              className={`text-[10px] font-mono px-1.5 py-0.5 rounded-full ${
                filterCategory === cat.key ? 'bg-white/20 text-white' : 'bg-white/[0.06] text-gray-400'
              }`}
            >
              {cat.count}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
};

export default LibraryToolbar;
