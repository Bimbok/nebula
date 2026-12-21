import React, { useState, useEffect, useCallback, useRef, useMemo, Suspense } from 'react';
import { GoogleDriveFile } from './types';
import { fetchVideosPage } from './services/googleDriveService';
import { parseMediaTitle } from './services/mediaTitleParser';
import { hasSavedSession, getStoredAccessToken } from './utils/authToken';
import { formatLibrarySize } from './utils/mediaFormat';
import { useGoogleAuth } from './hooks/useGoogleAuth';
import Header from './components/Header';
import Login from './components/Login';
import VideoGrid from './components/VideoGrid';
import ContinueWatching from './components/ContinueWatching';
import FolderExplorer from './components/FolderExplorer';
import ViewModeToggle from './components/ViewModeToggle';
import LibraryToolbar from './components/LibraryToolbar';
import LoadingState from './components/common/LoadingState';
import Loader from './components/Loader';

const VideoPlayer = React.lazy(() => import('./components/VideoPlayer'));

const readActiveVideoState = (): { video: GoogleDriveFile | null; resumeTime?: number } => {
  if (typeof window === 'undefined') return { video: null };
  try {
    const saved = sessionStorage.getItem('nebula_active_video');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed?.video?.id) {
        return {
          video: parsed.video,
          resumeTime: typeof parsed.resumeTime === 'number' ? parsed.resumeTime : undefined,
        };
      }
    }
  } catch {}
  return { video: null };
};

const App: React.FC = () => {
  const initialActive = useMemo(() => readActiveVideoState(), []);
  const [videos, setVideos] = useState<GoogleDriveFile[]>([]);
  const [selectedVideo, setSelectedVideo] = useState<GoogleDriveFile | null>(initialActive.video);
  const [initialResumeTime, setInitialResumeTime] = useState<number | undefined>(initialActive.resumeTime);
  const [isLoading, setIsLoading] = useState<boolean>(hasSavedSession);
  const [error, setError] = useState<string | null>(null);
  const [nextPageToken, setNextPageToken] = useState<string | undefined>(undefined);
  const [isLoadingMore, setIsLoadingMore] = useState<boolean>(false);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const refreshAccessTokenRef = useRef<() => Promise<string | null>>(async () => null);
  const videosLengthRef = useRef<number>(0);

  useEffect(() => {
    videosLengthRef.current = videos.length;
  }, [videos.length]);

  const fetchUserVideos = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const result = await fetchVideosPage(undefined, 36);
      setVideos(result.videos);
      setNextPageToken(result.nextPageToken);
    } catch (err: any) {
      console.error('Error fetching videos:', err);
      if (err?.status === 401 || err?.result?.error?.code === 401) {
        console.log('[Nebula Auth] Google API 401 detected, attempting token refresh...');
        const refreshedToken = await refreshAccessTokenRef.current();
        if (refreshedToken) {
          try {
            const retryResult = await fetchVideosPage(undefined, 36);
            setVideos(retryResult.videos);
            setNextPageToken(retryResult.nextPageToken);
            return;
          } catch (retryErr) {
            console.error('[Nebula Auth] Retry failed after refresh:', retryErr);
          }
        }
      }
      const detail = err?.result?.error?.message || err?.message || 'Failed to fetch videos from Google Drive.';
      setError(`Failed to fetch videos: ${detail}`);
    } finally {
      setIsLoading(false);
    }
  }, []);

  const handleLogoutComplete = useCallback(() => {
    setVideos([]);
    setSelectedVideo(null);
    setInitialResumeTime(undefined);
    try {
      sessionStorage.removeItem('nebula_active_video');
      const url = new URL(window.location.href);
      url.searchParams.delete('watch');
      window.history.replaceState({}, '', url.toString());
    } catch {}
  }, []);

  const {
    isSignedIn,
    isAuthRestoring,
    isSigningIn,
    configError,
    refreshAccessToken,
    handleLogin,
    handleLogout,
  } = useGoogleAuth({
    onSessionReady: () => {
      void fetchUserVideos();
    },
    onTokenAuthenticated: () => {
      if (videosLengthRef.current === 0) {
        void fetchUserVideos();
      }
    },
    onError: setError,
    onLoadingChange: setIsLoading,
    onLogoutComplete: handleLogoutComplete,
  });

  useEffect(() => {
    refreshAccessTokenRef.current = refreshAccessToken;
  }, [refreshAccessToken]);

  const loadMoreVideos = useCallback(async () => {
    if (!nextPageToken || isLoadingMore) return;
    setIsLoadingMore(true);
    try {
      const result = await fetchVideosPage(nextPageToken, 36);
      setVideos((prev) => {
        const seen = new Set(prev.map((v) => v.id));
        return [...prev, ...result.videos.filter((v) => !seen.has(v.id))];
      });
      setNextPageToken(result.nextPageToken);
    } catch (err: any) {
      console.error('Error loading more videos:', err);
      if (err?.status === 401 || err?.result?.error?.code === 401) {
        const refreshedToken = await refreshAccessTokenRef.current();
        if (refreshedToken) {
          try {
            const retryResult = await fetchVideosPage(nextPageToken, 36);
            setVideos((prev) => {
              const seen = new Set(prev.map((v) => v.id));
              return [...prev, ...retryResult.videos.filter((v) => !seen.has(v.id))];
            });
            setNextPageToken(retryResult.nextPageToken);
          } catch {}
        }
      }
    } finally {
      setIsLoadingMore(false);
    }
  }, [nextPageToken, isLoadingMore]);

  useEffect(() => {
    if (!loadMoreRef.current || !nextPageToken) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && !isLoadingMore) loadMoreVideos();
      },
      { rootMargin: '300px' }
    );
    observer.observe(loadMoreRef.current);
    return () => observer.disconnect();
  }, [nextPageToken, isLoadingMore, loadMoreVideos]);

  const handleSelectVideo = useCallback((video: GoogleDriveFile, resumeTime?: number) => {
    setSelectedVideo(video);
    setInitialResumeTime(resumeTime);
    try {
      sessionStorage.setItem('nebula_active_video', JSON.stringify({ video, resumeTime }));
      const url = new URL(window.location.href);
      url.searchParams.set('watch', video.id);
      window.history.replaceState({}, '', url.toString());
    } catch {}
  }, []);

  const handleClosePlayer = useCallback(() => {
    setSelectedVideo(null);
    setInitialResumeTime(undefined);
    try {
      sessionStorage.removeItem('nebula_active_video');
      const url = new URL(window.location.href);
      url.searchParams.delete('watch');
      window.history.replaceState({}, '', url.toString());
    } catch {}
  }, []);

  // Restore active video from URL if videos are loaded and player is not open
  useEffect(() => {
    if (!selectedVideo && videos.length > 0 && typeof window !== 'undefined') {
      const watchId = new URLSearchParams(window.location.search).get('watch');
      if (watchId) {
        const found = videos.find((v) => v.id === watchId);
        if (found) handleSelectVideo(found);
      }
    }
  }, [videos, selectedVideo, handleSelectVideo]);

  const [viewMode, setViewMode] = useState<'library' | 'folders'>(() => {
    if (typeof window !== 'undefined') {
      return new URLSearchParams(window.location.search).get('view') === 'folders'
        ? 'folders'
        : 'library';
    }
    return 'library';
  });

  const handleViewModeChange = (mode: 'library' | 'folders') => {
    setViewMode(mode);
    try {
      const url = new URL(window.location.href);
      if (mode === 'folders') url.searchParams.set('view', 'folders');
      else url.searchParams.delete('view');
      window.history.replaceState({}, '', url.toString());
    } catch {}
  };

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortBy, setSortBy] = useState<'date' | 'name' | 'size'>('date');
  const [filterCategory, setFilterCategory] = useState<'all' | '4k' | '1080p' | 'episodes' | 'movies'>('all');

  const stats = useMemo(() => {
    let totalBytes = 0;
    let uhdCount = 0;
    let fhdCount = 0;
    let episodeCount = 0;
    let movieCount = 0;

    for (const v of videos) {
      totalBytes += parseInt(v.size || '0', 10) || 0;
      const h = v.videoMediaMetadata?.height;
      if (h && h >= 2160) uhdCount++;
      else if (h && h >= 1080) fhdCount++;
      if (parseMediaTitle(v.name).isEpisode) episodeCount++;
      else movieCount++;
    }

    return {
      totalBytes,
      sizeStr: formatLibrarySize(totalBytes),
      uhdCount,
      fhdCount,
      episodeCount,
      movieCount,
    };
  }, [videos]);

  const filteredVideos = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    const list = videos.filter((v) => {
      if (q && !v.name.toLowerCase().includes(q)) return false;
      if (filterCategory === '4k') {
        return Boolean(v.videoMediaMetadata?.height && v.videoMediaMetadata.height >= 2160);
      }
      if (filterCategory === '1080p') {
        return Boolean(
          v.videoMediaMetadata?.height &&
            v.videoMediaMetadata.height >= 1080 &&
            v.videoMediaMetadata.height < 2160
        );
      }
      if (filterCategory === 'episodes') return parseMediaTitle(v.name).isEpisode;
      if (filterCategory === 'movies') return !parseMediaTitle(v.name).isEpisode;
      return true;
    });

    if (sortBy === 'name') return list.slice().sort((a, b) => a.name.localeCompare(b.name));
    if (sortBy === 'size') {
      return list.slice().sort((a, b) => parseInt(b.size || '0', 10) - parseInt(a.size || '0', 10));
    }
    return list;
  }, [videos, searchQuery, sortBy, filterCategory]);

  if (configError) {
    return (
      <div className="min-h-screen bg-[#06080d] text-gray-100 font-sans flex items-center justify-center p-4">
        <div className="bg-red-500/10 border border-red-500/30 text-red-200 p-6 rounded-2xl text-center max-w-lg mx-auto backdrop-blur-xl shadow-2xl">
          <h2 className="text-xl font-bold mb-2 text-white">Application Configuration Error</h2>
          <p className="text-xs text-red-300 leading-relaxed">{configError}</p>
        </div>
      </div>
    );
  }

  return (
    <div
      onContextMenu={(e) => e.preventDefault()}
      className="min-h-screen bg-[#06080d] text-gray-100 font-sans relative overflow-x-hidden selection:bg-indigo-500/30 selection:text-indigo-200"
    >
      <div className="fixed top-0 left-1/4 w-[600px] h-[350px] bg-gradient-to-br from-cyan-500/[0.07] to-transparent blur-[140px] pointer-events-none -z-10" />
      <div className="fixed top-0 right-1/4 w-[600px] h-[350px] bg-gradient-to-bl from-indigo-500/[0.08] via-purple-500/[0.05] to-transparent blur-[140px] pointer-events-none -z-10" />

      <Header isSignedIn={isSignedIn} onLogout={handleLogout} token={getStoredAccessToken()} />

      <main className="p-4 sm:p-6 md:p-8 max-w-7xl mx-auto">
        {error && (
          <div className="bg-red-500/10 border border-red-500/20 text-red-300 px-4 py-3 rounded-2xl text-xs sm:text-sm text-center mb-6 backdrop-blur-md animate-pop-in">
            {error}
          </div>
        )}

        {isAuthRestoring ? (
          <LoadingState message="Connecting to Google Drive..." />
        ) : !isSignedIn ? (
          <Login onLogin={handleLogin} isLoading={isSigningIn} />
        ) : isLoading ? (
          <LoadingState message="Scanning Google Drive Library..." />
        ) : (
          <div className="space-y-6">
            <ViewModeToggle
              viewMode={viewMode}
              videoCount={videos.length}
              onChange={handleViewModeChange}
            />

            {viewMode === 'folders' ? (
              <FolderExplorer onSelectVideo={handleSelectVideo} />
            ) : (
              <>
                <LibraryToolbar
                  searchQuery={searchQuery}
                  onSearchChange={setSearchQuery}
                  sortBy={sortBy}
                  onSortChange={setSortBy}
                  filterCategory={filterCategory}
                  onFilterChange={setFilterCategory}
                  totalVideos={videos.length}
                  filteredCount={filteredVideos.length}
                  stats={stats}
                  onRefresh={fetchUserVideos}
                />

                {!searchQuery.trim() && filterCategory === 'all' && (
                  <ContinueWatching onSelectVideo={handleSelectVideo} />
                )}

                <VideoGrid videos={filteredVideos} onSelectVideo={handleSelectVideo} />

                {nextPageToken && (
                  <div ref={loadMoreRef} className="py-12 flex flex-col items-center justify-center space-y-3">
                    {isLoadingMore ? (
                      <div className="flex items-center space-x-2.5 text-indigo-400">
                        <Loader size="sm" />
                        <span className="text-xs font-mono">Loading more videos...</span>
                      </div>
                    ) : (
                      <button
                        onClick={loadMoreVideos}
                        className="px-6 py-2.5 bg-white/[0.04] hover:bg-white/[0.08] text-gray-300 hover:text-white rounded-xl text-xs font-medium border border-white/[0.08] transition-all duration-200 shadow-sm"
                      >
                        Load More Videos
                      </button>
                    )}
                  </div>
                )}

                {!nextPageToken && videos.length > 0 && (
                  <div className="py-10 text-center text-[11px] text-gray-400 font-mono">
                    All {videos.length} videos loaded from your Google Drive
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </main>

      {selectedVideo && (
        <Suspense
          fallback={
            <div className="fixed inset-0 bg-black/95 backdrop-blur-2xl flex flex-col items-center justify-center z-50 space-y-3">
              <Loader size="lg" />
              <p className="text-xs font-mono text-gray-300">Loading player...</p>
            </div>
          }
        >
          <VideoPlayer
            video={selectedVideo}
            initialSeekTime={initialResumeTime}
            onClose={handleClosePlayer}
          />
        </Suspense>
      )}
    </div>
  );
};

export default App;
