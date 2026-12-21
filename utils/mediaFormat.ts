export function formatTimestamp(totalSeconds: number): string {
  if (isNaN(totalSeconds) || totalSeconds < 0 || !isFinite(totalSeconds)) return '00:00';
  const s = Math.floor(totalSeconds % 60);
  const m = Math.floor((totalSeconds / 60) % 60);
  const h = Math.floor(totalSeconds / 3600);
  const pad = (n: number) => n.toString().padStart(2, '0');
  if (h > 0) {
    return `${pad(h)}:${pad(m)}:${pad(s)}`;
  }
  return `${pad(m)}:${pad(s)}`;
}

export function formatDurationMillis(millis?: string): string | null {
  if (!millis) return null;
  const totalSeconds = Math.floor(parseInt(millis, 10) / 1000);
  if (isNaN(totalSeconds) || totalSeconds <= 0) return null;
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => n.toString().padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

export function formatFileSize(bytes?: string): string | null {
  if (!bytes) return null;
  const num = parseInt(bytes, 10);
  if (isNaN(num) || num <= 0) return null;
  if (num > 1024 * 1024 * 1024) {
    return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  return `${(num / (1024 * 1024)).toFixed(0)} MB`;
}

export function formatLibrarySize(totalBytes: number): string {
  if (totalBytes > 1024 * 1024 * 1024 * 1024) {
    return `${(totalBytes / (1024 * 1024 * 1024 * 1024)).toFixed(1)} TB`;
  }
  if (totalBytes > 1024 * 1024 * 1024) {
    return `${(totalBytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  }
  if (totalBytes > 0) {
    return `${(totalBytes / (1024 * 1024)).toFixed(0)} MB`;
  }
  return '';
}

export function formatRemainingTime(current: number, total: number): string {
  if (!total || total <= current) return '';
  const remaining = total - current;
  const hours = Math.floor(remaining / 3600);
  const minutes = Math.floor((remaining % 3600) / 60);
  return hours > 0 ? `${hours}h ${minutes}m left` : `${Math.max(1, minutes)}m left`;
}

export function getResolutionInfo(height?: number): { label: string; tier: '4k' | '1080p' | 'other' } | null {
  if (!height || height <= 0) return null;
  if (height >= 2160) return { label: '4K UHD', tier: '4k' };
  if (height >= 1080) return { label: '1080p', tier: '1080p' };
  return { label: `${height}p`, tier: 'other' };
}
