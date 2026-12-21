import React from 'react';
import { GoogleDriveFile } from '../types';
import VideoItem from './VideoItem';
import EmptyState from './common/EmptyState';

interface VideoGridProps {
  videos: GoogleDriveFile[];
  onSelectVideo: (video: GoogleDriveFile) => void;
}

const VideoGrid: React.FC<VideoGridProps> = ({ videos, onSelectVideo }) => {
  if (videos.length === 0) {
    return (
      <EmptyState
        title="No Videos Found"
        description="No matching media files were found for this filter or search query. Try choosing another category or clearing your search."
      />
    );
  }

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4 sm:gap-5">
      {videos.map((video) => (
        <VideoItem key={video.id} video={video} onSelect={onSelectVideo} />
      ))}
    </div>
  );
};

export default VideoGrid;
