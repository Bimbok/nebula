export function getStoredAccessToken(): string {
  if (typeof window === 'undefined') return '';
  const gapiToken = window.gapi?.client?.getToken?.()?.access_token;
  if (gapiToken) return gapiToken;
  try {
    const stored = localStorage.getItem('gdrive_oauth_token');
    if (stored) {
      const parsed = JSON.parse(stored);
      if (parsed?.access_token) return parsed.access_token;
    }
  } catch {}
  try {
    const match = document.cookie.match(/gdrive_token=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : '';
  } catch {
    return '';
  }
}

export function hasSavedSession(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    return Boolean(
      localStorage.getItem('gdrive_oauth_token') ||
      localStorage.getItem('gdrive_refresh_token') ||
      localStorage.getItem('gdrive_logged_in') === 'true' ||
      (document.cookie && (document.cookie.includes('gdrive_token=') || document.cookie.includes('gdrive_refresh_token='))) ||
      params.get('token') ||
      params.get('auth_token') ||
      params.get('refresh_token')
    );
  } catch {
    return false;
  }
}

export function buildThumbnailUrl(fileId: string, token: string, thumbnailLink?: string): string {
  return `/api/thumbnail?fileId=${fileId}&token=${encodeURIComponent(token)}${
    thumbnailLink ? '&url=' + encodeURIComponent(thumbnailLink) : ''
  }`;
}
