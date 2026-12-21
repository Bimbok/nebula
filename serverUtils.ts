export function parseDuration(val: any): number {
  if (!val) return 0;
  if (typeof val === 'number') return isFinite(val) && !isNaN(val) ? val : 0;
  if (typeof val !== 'string') return 0;
  const trimmed = val.trim();
  if (trimmed.includes(':')) {
    const parts = trimmed.split(':');
    if (parts.length === 3) {
      return (parseFloat(parts[0]) || 0) * 3600 + (parseFloat(parts[1]) || 0) * 60 + (parseFloat(parts[2]) || 0);
    }
    if (parts.length === 2) {
      return (parseFloat(parts[0]) || 0) * 60 + (parseFloat(parts[1]) || 0);
    }
  }
  const n = parseFloat(trimmed);
  return isNaN(n) ? 0 : n;
}

export function safeCacheName(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80) || 'unknown';
}

export function buildDriveMediaUrl(fileId: string): string {
  return `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
}
