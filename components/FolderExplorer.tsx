import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { GoogleDriveFile, GoogleDriveFolder, BreadcrumbItem } from '../types';
import { fetchFolderContents } from '../services/googleDriveService';
import VideoItem from './VideoItem';
import Loader from './Loader';
import EmptyState from './common/EmptyState';
import LoadingState from './common/LoadingState';
import SearchInput from './common/SearchInput';
import FolderBreadcrumbs, { ArrowUpIcon, FolderOpenIcon } from './folder/FolderBreadcrumbs';
import FolderCard from './folder/FolderCard';

interface FolderExplorerProps {
  onSelectVideo: (video: GoogleDriveFile) => void;
  initialFolderId?: string;
  initialBreadcrumbs?: BreadcrumbItem[];
}

const RefreshIcon: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" {...props}>
    <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67" />
  </svg>
);

const VideoIcon: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" {...props}>
    <rect x="2" y="4" width="20" height="16" rx="2.18" />
    <path d="m10 9 5 3-5 3V9z" />
  </svg>
);

const FolderExplorer: React.FC<FolderExplorerProps> = ({
  onSelectVideo,
  initialFolderId = 'root',
  initialBreadcrumbs = [{ id: 'root', name: 'My Drive' }],
}) => {
  const [currentFolderId, setCurrentFolderId] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      const p = new URLSearchParams(window.location.search).get('folder');
      if (p) return p;
    }
    return initialFolderId;
  });

  const [breadcrumbs, setBreadcrumbs] = useState<BreadcrumbItem[]>(() => {
    if (typeof window !== 'undefined') {
      try {
        const raw = sessionStorage.getItem('nebula_folder_breadcrumbs');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length > 0) return parsed;
        }
      } catch {}
    }
    return initialBreadcrumbs;
  });

  const [folders, setFolders] = useState<GoogleDriveFolder[]>([]);
  const [videos, setVideos] = useState<GoogleDriveFile[]>([]);
  const [nextPageToken, setNextPageToken] = useState<string | undefined>(undefined);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isLoadingMore, setIsLoadingMore] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortBy, setSortBy] = useState<'name' | 'date' | 'size'>('name');

  const folderCacheRef = useRef<
    Map<string, { folders: GoogleDriveFolder[]; videos: GoogleDriveFile[]; nextPageToken?: string }>
  >(new Map());

  useEffect(() => {
    try {
      sessionStorage.setItem('nebula_folder_id', currentFolderId);
      sessionStorage.setItem('nebula_folder_breadcrumbs', JSON.stringify(breadcrumbs));
      const url = new URL(window.location.href);
      if (currentFolderId === 'root') url.searchParams.delete('folder');
      else url.searchParams.set('folder', currentFolderId);
      window.history.replaceState({}, '', url.toString());
    } catch {}
  }, [currentFolderId, breadcrumbs]);

  const loadFolder = useCallback(async (folderId: string, forceRefresh = false) => {
    if (!forceRefresh && folderCacheRef.current.has(folderId)) {
      const cached = folderCacheRef.current.get(folderId)!;
      setFolders(cached.folders);
      setVideos(cached.videos);
      setNextPageToken(cached.nextPageToken);
      setIsLoading(false);
      setError(null);
      return;
    }

    setIsLoading(true);
    setError(null);
    try {
      const res = await fetchFolderContents(folderId);
      setFolders(res.folders);
      setVideos(res.videos);
      setNextPageToken(res.nextPageToken);
      folderCacheRef.current.set(folderId, {
        folders: res.folders,
        videos: res.videos,
        nextPageToken: res.nextPageToken,
      });
    } catch (err: any) {
      console.error('[FolderExplorer] Failed to load folder contents:', err);
      setError(
        err?.result?.error?.message ||
          err?.message ||
          'Failed to open folder. Please check your network and permissions.'
      );
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadFolder(currentFolderId);
  }, [currentFolderId, loadFolder]);

  const handleLoadMore = async () => {
    if (!nextPageToken || isLoadingMore) return;
    setIsLoadingMore(true);
    try {
      const res = await fetchFolderContents(currentFolderId);
      setVideos((prev) => {
        const seen = new Set(prev.map((v) => v.id));
        return [...prev, ...res.videos.filter((v) => !seen.has(v.id))];
      });
      setFolders((prev) => {
        const seen = new Set(prev.map((f) => f.id));
        return [...prev, ...res.folders.filter((f) => !seen.has(f.id))];
      });
      setNextPageToken(res.nextPageToken);
    } catch (err) {
      console.warn('Failed to load more items in folder', err);
    } finally {
      setIsLoadingMore(false);
    }
  };

  const handleOpenFolder = (folder: GoogleDriveFolder) => {
    setSearchQuery('');
    setBreadcrumbs((prev) => [
      ...prev.filter((b) => b.id !== folder.id),
      { id: folder.id, name: folder.name },
    ]);
    setCurrentFolderId(folder.id);
  };

  const handleNavigateToBreadcrumb = (crumb: BreadcrumbItem, index: number) => {
    if (crumb.id === currentFolderId) return;
    setSearchQuery('');
    setBreadcrumbs((prev) => prev.slice(0, index + 1));
    setCurrentFolderId(crumb.id);
  };

  const handleNavigateUp = () => {
    if (breadcrumbs.length <= 1) return;
    setSearchQuery('');
    const newCrumbs = breadcrumbs.slice(0, breadcrumbs.length - 1);
    setBreadcrumbs(newCrumbs);
    setCurrentFolderId(newCrumbs[newCrumbs.length - 1]?.id || 'root');
  };

  const handleRefresh = () => {
    folderCacheRef.current.delete(currentFolderId);
    loadFolder(currentFolderId, true);
  };

  const filteredFolders = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    const list = q ? folders.filter((f) => f.name.toLowerCase().includes(q)) : folders;
    return list.slice().sort((a, b) => a.name.localeCompare(b.name));
  }, [folders, searchQuery]);

  const filteredVideos = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    const list = q ? videos.filter((v) => v.name.toLowerCase().includes(q)) : videos;
    if (sortBy === 'name') return list.slice().sort((a, b) => a.name.localeCompare(b.name));
    if (sortBy === 'size') {
      return list.slice().sort((a, b) => parseInt(b.size || '0', 10) - parseInt(a.size || '0', 10));
    }
    return list.slice().sort((a, b) => {
      const timeA = a.modifiedTime ? new Date(a.modifiedTime).getTime() : 0;
      const timeB = b.modifiedTime ? new Date(b.modifiedTime).getTime() : 0;
      return timeB - timeA;
    });
  }, [videos, searchQuery, sortBy]);

  const isRoot = currentFolderId === 'root';
  const totalItems = folders.length + videos.length;

  return (
    <div className="space-y-5 animate-pop-in">
      <div className="glass-panel p-3 sm:p-4 rounded-3xl border border-white/10 shadow-2xl space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <FolderBreadcrumbs
            breadcrumbs={breadcrumbs}
            isRoot={isRoot}
            onNavigateUp={handleNavigateUp}
            onNavigateTo={handleNavigateToBreadcrumb}
          />

          <div className="flex items-center justify-between sm:justify-end space-x-2 shrink-0">
            <div className="flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-white/[0.035] border border-white/[0.06] text-gray-400 font-mono text-[11px]">
              <span className="text-gray-200 font-semibold">{folders.length}</span>
              <span>folders</span>
              <span className="text-gray-600">•</span>
              <span className="text-gray-200 font-semibold">{videos.length}</span>
              <span>videos</span>
            </div>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'name' | 'date' | 'size')}
              className="bg-[#07090f]/90 border border-white/[0.08] text-gray-300 rounded-xl px-3 py-1.5 text-xs focus:outline-none focus:border-indigo-500/50 transition-colors"
            >
              <option value="name">Name (A-Z)</option>
              <option value="date">Recently Modified</option>
              <option value="size">File Size (Largest)</option>
            </select>

            <button
              onClick={handleRefresh}
              title="Refresh this folder"
              className="p-2 bg-white/[0.04] hover:bg-white/[0.08] text-gray-300 hover:text-white rounded-xl border border-white/[0.08] transition-all flex items-center justify-center group"
            >
              <RefreshIcon className="w-3.5 h-3.5 transition-transform group-hover:rotate-180 duration-500" />
            </button>
          </div>
        </div>

        {totalItems > 4 && (
          <div className="pt-1 border-t border-white/[0.04]">
            <SearchInput
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder={`Filter items in ${breadcrumbs[breadcrumbs.length - 1]?.name || 'current folder'}...`}
              compact
            />
          </div>
        )}
      </div>

      {error && (
        <div className="bg-red-500/10 border border-red-500/20 text-red-300 px-4 py-3 rounded-2xl text-xs text-center backdrop-blur-md animate-pop-in">
          {error}
        </div>
      )}

      {isLoading ? (
        <LoadingState
          message="Reading Google Drive folder..."
          mascotSize="lg"
          heightClass="h-64"
        />
      ) : (
        <div className="space-y-6">
          {filteredFolders.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center space-x-2 px-1 text-xs font-semibold text-gray-400 uppercase tracking-wider">
                <FolderOpenIcon className="w-4 h-4 text-indigo-400" />
                <span>Folders ({filteredFolders.length})</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
                {filteredFolders.map((folder) => (
                  <FolderCard key={folder.id} folder={folder} onOpen={handleOpenFolder} />
                ))}
              </div>
            </div>
          )}

          {filteredVideos.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center space-x-2 px-1 text-xs font-semibold text-gray-400 uppercase tracking-wider">
                <VideoIcon className="w-4 h-4 text-emerald-400" />
                <span>Videos ({filteredVideos.length})</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4 sm:gap-5">
                {filteredVideos.map((video) => (
                  <VideoItem key={video.id} video={video} onSelect={onSelectVideo} />
                ))}
              </div>

              {nextPageToken && (
                <div className="py-6 flex flex-col items-center justify-center">
                  <button
                    onClick={handleLoadMore}
                    disabled={isLoadingMore}
                    className="px-6 py-2.5 bg-white/[0.04] hover:bg-white/[0.08] text-gray-300 hover:text-white rounded-xl text-xs font-medium border border-white/[0.08] transition-all duration-200 shadow-sm disabled:opacity-50 flex items-center space-x-2"
                  >
                    {isLoadingMore ? (
                      <>
                        <Loader size="sm" />
                        <span>Loading more items...</span>
                      </>
                    ) : (
                      <span>Load More Videos in this Folder</span>
                    )}
                  </button>
                </div>
              )}
            </div>
          )}

          {filteredFolders.length === 0 && filteredVideos.length === 0 && (
            <EmptyState
              className="py-20"
              title={searchQuery ? 'No Matching Items' : 'This Folder is Empty'}
              description={
                searchQuery
                  ? `No folders or videos matched "${searchQuery}" in this directory.`
                  : 'There are no subfolders or playable video files in this folder.'
              }
              action={
                !isRoot ? (
                  <button
                    onClick={handleNavigateUp}
                    className="px-5 py-2 rounded-xl bg-indigo-600/30 hover:bg-indigo-600/50 border border-indigo-500/40 text-xs font-medium text-white transition-all inline-flex items-center space-x-2 shadow-lg"
                  >
                    <ArrowUpIcon className="w-3.5 h-3.5 text-indigo-300" />
                    <span>Back to Parent Folder</span>
                  </button>
                ) : undefined
              }
            />
          )}
        </div>
      )}
    </div>
  );
};

export default FolderExplorer;
