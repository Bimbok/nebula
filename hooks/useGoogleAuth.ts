import { useState, useEffect, useCallback, useRef } from 'react';
import { TokenClient, CodeClient } from '../types';
import { GOOGLE_API_KEY, GOOGLE_CLIENT_ID, SCOPES } from '../constants';
import { hasSavedSession } from '../utils/authToken';

declare global {
  interface Window {
    gapi: any;
    google: any;
    tokenClient?: TokenClient;
    codeClient?: CodeClient;
  }
}

interface UseGoogleAuthOptions {
  onSessionReady: () => void;
  onTokenAuthenticated?: () => void;
  onError: (message: string | null) => void;
  onLoadingChange: (loading: boolean) => void;
  onLogoutComplete: () => void;
}

export function useGoogleAuth({
  onSessionReady,
  onTokenAuthenticated,
  onError,
  onLoadingChange,
  onLogoutComplete,
}: UseGoogleAuthOptions) {
  const [isSignedIn, setIsSignedIn] = useState<boolean>(false);
  const [isAuthRestoring, setIsAuthRestoring] = useState<boolean>(hasSavedSession);
  const [isSigningIn, setIsSigningIn] = useState<boolean>(false);
  const [isGapiLoaded, setIsGapiLoaded] = useState(false);
  const [isGsiLoaded, setIsGsiLoaded] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);
  const [activeClientId, setActiveClientId] = useState<string>(GOOGLE_CLIENT_ID);
  const [hasClientSecret, setHasClientSecret] = useState<boolean>(false);

  const tokenRefreshTimeoutRef = useRef<any>(null);
  const refreshAccessTokenRef = useRef<() => Promise<string | null>>(async () => null);
  const onSessionReadyRef = useRef(onSessionReady);
  const onTokenAuthenticatedRef = useRef(onTokenAuthenticated);
  const onErrorRef = useRef(onError);
  const onLoadingChangeRef = useRef(onLoadingChange);
  const onLogoutCompleteRef = useRef(onLogoutComplete);

  useEffect(() => {
    onSessionReadyRef.current = onSessionReady;
    onTokenAuthenticatedRef.current = onTokenAuthenticated;
    onErrorRef.current = onError;
    onLoadingChangeRef.current = onLoadingChange;
    onLogoutCompleteRef.current = onLogoutComplete;
  });

  // Safety fallback: if auth restoration takes longer than 6 seconds, show login interface
  useEffect(() => {
    if (!isAuthRestoring) return;
    const timer = setTimeout(() => {
      setIsAuthRestoring(false);
      onLoadingChangeRef.current(false);
    }, 6000);
    return () => clearTimeout(timer);
  }, [isAuthRestoring]);

  // Load runtime OAuth config and inject gapi / gsi scripts
  useEffect(() => {
    let scriptGapi: HTMLScriptElement | null = null;
    let scriptGsi: HTMLScriptElement | null = null;

    const initAuthFlow = async () => {
      let clientId =
        GOOGLE_CLIENT_ID ||
        (window as any).NEBULA_CONFIG?.GOOGLE_CLIENT_ID ||
        (window as any).process?.env?.GOOGLE_CLIENT_ID;
      let apiKey =
        GOOGLE_API_KEY ||
        (window as any).NEBULA_CONFIG?.GOOGLE_API_KEY ||
        (window as any).process?.env?.GOOGLE_API_KEY;

      try {
        const res = await fetch('/api/config');
        if (res.ok) {
          const data = await res.json();
          if (data.GOOGLE_CLIENT_ID) {
            clientId = data.GOOGLE_CLIENT_ID;
            apiKey = data.GOOGLE_API_KEY || apiKey;
          }
          if (typeof data.hasClientSecret === 'boolean') {
            setHasClientSecret(data.hasClientSecret);
          }
        }
      } catch {}

      if (!clientId) {
        setConfigError(
          'Configuration error: Google Client ID is missing. Please set GOOGLE_CLIENT_ID in your Render environment variables or .env.local file.'
        );
        onLoadingChangeRef.current(false);
        return;
      }

      if (clientId.includes('YOUR_') || (apiKey && apiKey.includes('YOUR_'))) {
        setConfigError(
          'Configuration error: Please replace placeholder Client ID with your actual credentials.'
        );
        onLoadingChangeRef.current(false);
        return;
      }

      setActiveClientId(clientId);

      scriptGapi = document.createElement('script');
      scriptGapi.src = 'https://apis.google.com/js/api.js';
      scriptGapi.async = true;
      scriptGapi.defer = true;
      scriptGapi.onload = () => {
        window.gapi.load('client', () => {
          const initConfig: { discoveryDocs: string[]; apiKey?: string } = {
            discoveryDocs: ['https://www.googleapis.com/discovery/v1/apis/drive/v3/rest'],
          };
          if (apiKey && apiKey.trim().length > 0) {
            initConfig.apiKey = apiKey.trim();
          }

          window.gapi.client
            .init(initConfig)
            .then(() => {
              setIsGapiLoaded(true);
            })
            .catch((err: any) => {
              console.error('Error initializing gapi client:', err);
              const detailMsg =
                err?.error?.message ||
                err?.details ||
                (typeof err === 'object' ? JSON.stringify(err) : String(err));
              onErrorRef.current(
                `Failed to initialize Google API client (${detailMsg}). Ensure Google Drive API is enabled in your Google Cloud Console.`
              );
              onLoadingChangeRef.current(false);
              setIsAuthRestoring(false);
            });
        });
      };
      scriptGapi.onerror = () => {
        onErrorRef.current(
          'Failed to load Google API script. Please check your network connection and ad-blockers.'
        );
        onLoadingChangeRef.current(false);
        setIsAuthRestoring(false);
      };
      document.body.appendChild(scriptGapi);

      scriptGsi = document.createElement('script');
      scriptGsi.src = 'https://accounts.google.com/gsi/client';
      scriptGsi.async = true;
      scriptGsi.defer = true;
      scriptGsi.onload = () => setIsGsiLoaded(true);
      scriptGsi.onerror = () => {
        onErrorRef.current(
          'Failed to load Google Sign-In script. Please check your network connection and ad-blockers.'
        );
        onLoadingChangeRef.current(false);
        setIsAuthRestoring(false);
      };
      document.body.appendChild(scriptGsi);
    };

    initAuthFlow();

    return () => {
      if (scriptGapi && document.body.contains(scriptGapi)) document.body.removeChild(scriptGapi);
      if (scriptGsi && document.body.contains(scriptGsi)) document.body.removeChild(scriptGsi);
    };
  }, []);

  const persistTokenSession = useCallback((tokenResponse: any) => {
    if (window.gapi?.client) {
      window.gapi.client.setToken(tokenResponse);
    }
    setIsSignedIn(true);
    setIsAuthRestoring(false);
    setIsSigningIn(false);

    const expiresIn = tokenResponse.expires_in ? parseInt(tokenResponse.expires_in, 10) : 3600;
    const expiresAt = Date.now() + (expiresIn - 60) * 1000;

    localStorage.setItem('gdrive_logged_in', 'true');
    localStorage.setItem(
      'gdrive_oauth_token',
      JSON.stringify({ ...tokenResponse, expires_at: expiresAt })
    );

    if (tokenResponse.refresh_token) {
      localStorage.setItem('gdrive_refresh_token', tokenResponse.refresh_token);
    }

    // Save cookies for Smart TV & LAN streaming persistence
    document.cookie = `gdrive_token=${encodeURIComponent(tokenResponse.access_token)}; max-age=2592000; path=/; SameSite=Lax`;
    if (tokenResponse.refresh_token) {
      document.cookie = `gdrive_refresh_token=${encodeURIComponent(tokenResponse.refresh_token)}; max-age=31536000; path=/; SameSite=Lax`;
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('nebula:token_refreshed', { detail: tokenResponse.access_token })
      );
    }

    if (tokenRefreshTimeoutRef.current) clearTimeout(tokenRefreshTimeoutRef.current);
    const refreshMs = Math.max(60000, (expiresIn - 300) * 1000);
    tokenRefreshTimeoutRef.current = setTimeout(() => {
      console.log('[Nebula Auth] Background proactive token refresh triggered');
      refreshAccessTokenRef.current();
    }, refreshMs);
  }, []);

  const refreshAccessToken = useCallback(async (): Promise<string | null> => {
    try {
      const savedRefreshToken = localStorage.getItem('gdrive_refresh_token');
      const hasCookieRefreshToken =
        typeof document !== 'undefined' && document.cookie.includes('gdrive_refresh_token=');

      if (!savedRefreshToken && !hasCookieRefreshToken) {
        if (window.tokenClient) {
          window.tokenClient.requestAccessToken({ prompt: '' });
        }
        return null;
      }

      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: savedRefreshToken || undefined }),
      });

      if (res.ok) {
        const data = await res.json();
        if (data.access_token) {
          persistTokenSession(data);
          return data.access_token;
        }
      } else {
        const errData = await res.json().catch(() => ({}));
        if (errData?.error === 'no_refresh_token') {
          setIsAuthRestoring(false);
          onLoadingChangeRef.current(false);
        }
      }
    } catch (err) {
      console.warn('[Nebula Auth] Server token refresh notice:', err);
    }

    if (window.tokenClient) {
      window.tokenClient.requestAccessToken({ prompt: '' });
    }

    return null;
  }, [persistTokenSession]);

  useEffect(() => {
    refreshAccessTokenRef.current = refreshAccessToken;
  }, [refreshAccessToken]);

  // Verify token validity when browser tab is refocused or wakes from sleep
  useEffect(() => {
    const handleVisibilityOrFocus = () => {
      if (document.visibilityState !== 'visible') return;
      const savedTokenStr = localStorage.getItem('gdrive_oauth_token');
      if (!savedTokenStr) return;
      try {
        const parsed = JSON.parse(savedTokenStr);
        if (parsed?.expires_at && parsed.expires_at < Date.now() + 180000) {
          console.log('[Nebula Auth] Tab became active and token is expiring soon, refreshing...');
          refreshAccessTokenRef.current();
        }
      } catch {}
    };

    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
    };
  }, []);

  // Restore persistent login session from URL query param / cookie / localStorage
  useEffect(() => {
    if (!isGapiLoaded) return;

    const urlParams = new URLSearchParams(window.location.search);
    const urlToken = urlParams.get('token') || urlParams.get('auth_token');
    const urlRefreshToken = urlParams.get('refresh_token');

    if (urlToken) {
      const tokenObj = {
        access_token: urlToken,
        expires_at: Date.now() + 30 * 24 * 3600 * 1000,
      };
      localStorage.setItem('gdrive_logged_in', 'true');
      localStorage.setItem('gdrive_oauth_token', JSON.stringify(tokenObj));
      document.cookie = `gdrive_token=${encodeURIComponent(urlToken)}; max-age=2592000; path=/; SameSite=Lax`;
      if (urlRefreshToken) {
        localStorage.setItem('gdrive_refresh_token', urlRefreshToken);
        document.cookie = `gdrive_refresh_token=${encodeURIComponent(urlRefreshToken)}; max-age=31536000; path=/; SameSite=Lax`;
      }
      window.history.replaceState({}, document.title, window.location.pathname);
      window.gapi.client.setToken(tokenObj);
      setIsSignedIn(true);
      setIsAuthRestoring(false);
      onSessionReadyRef.current();
      return;
    }

    const savedTokenStr = localStorage.getItem('gdrive_oauth_token');
    const savedRefreshToken = localStorage.getItem('gdrive_refresh_token');
    const wasLoggedIn = localStorage.getItem('gdrive_logged_in') === 'true';

    if (savedTokenStr) {
      try {
        const parsed = JSON.parse(savedTokenStr);
        if (parsed?.access_token) {
          window.gapi.client.setToken(parsed);
          setIsSignedIn(true);
          setIsAuthRestoring(false);

          if (parsed.expires_at && parsed.expires_at > Date.now() + 180000) {
            onSessionReadyRef.current();
            const remainingMs = Math.max(60000, parsed.expires_at - Date.now() - 300000);
            if (tokenRefreshTimeoutRef.current) clearTimeout(tokenRefreshTimeoutRef.current);
            tokenRefreshTimeoutRef.current = setTimeout(() => {
              refreshAccessTokenRef.current();
            }, remainingMs);
            return;
          }
          if (savedRefreshToken) {
            refreshAccessTokenRef.current().then(() => {
              onSessionReadyRef.current();
            });
            return;
          }
          setIsAuthRestoring(false);
          onLoadingChangeRef.current(false);
          if (window.tokenClient) {
            window.tokenClient.requestAccessToken({ prompt: '' });
          }
          return;
        }
      } catch (e) {
        console.error('Failed to parse saved session token', e);
        setIsAuthRestoring(false);
      }
    } else if (savedRefreshToken) {
      refreshAccessTokenRef.current().then((newToken) => {
        if (newToken) {
          onSessionReadyRef.current();
        } else {
          setIsAuthRestoring(false);
          onLoadingChangeRef.current(false);
        }
      });
      return;
    } else if (wasLoggedIn && window.tokenClient) {
      window.tokenClient.requestAccessToken({ prompt: '' });
      return;
    } else if (!wasLoggedIn && !savedTokenStr) {
      setIsAuthRestoring(false);
      onLoadingChangeRef.current(false);
    }
  }, [isGapiLoaded, hasClientSecret]);

  // Initialize GIS OAuth clients once gapi & gsi scripts are ready
  useEffect(() => {
    if (!isGapiLoaded || !isGsiLoaded || !activeClientId) return;

    try {
      if (hasClientSecret) {
        window.codeClient = window.google.accounts.oauth2.initCodeClient({
          client_id: activeClientId,
          scope: SCOPES,
          ux_mode: 'popup',
          prompt: 'consent',
          callback: async (authResponse: any) => {
            setIsSigningIn(false);
            if (authResponse.error) {
              console.warn('[Nebula Auth] Google Code Client notice:', authResponse.error);
              if (
                authResponse.error !== 'interaction_required' &&
                authResponse.error !== 'immediate_failed'
              ) {
                onErrorRef.current(
                  `Google Sign-In Error: ${authResponse.error_description || authResponse.error}`
                );
              }
              onLoadingChangeRef.current(false);
              setIsAuthRestoring(false);
              return;
            }
            if (authResponse.code) {
              try {
                onLoadingChangeRef.current(true);
                const res = await fetch('/api/auth/token', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ code: authResponse.code }),
                });
                const tokenData = await res.json();
                if (!res.ok || tokenData.error) {
                  throw new Error(
                    tokenData.error_description ||
                      tokenData.error ||
                      'Failed to exchange authorization code'
                  );
                }
                persistTokenSession(tokenData);
                onSessionReadyRef.current();
              } catch (err: any) {
                console.error('[Nebula Auth] Token exchange failed:', err);
                onErrorRef.current(`Sign-in exchange failed: ${err.message || 'Unknown error'}`);
              } finally {
                onLoadingChangeRef.current(false);
                setIsAuthRestoring(false);
              }
            }
          },
          error_callback: (err: any) => {
            console.error('[Nebula Auth] Code client error callback:', err);
            setIsSigningIn(false);
            onLoadingChangeRef.current(false);
            setIsAuthRestoring(false);
          },
        });
      }

      window.tokenClient = window.google.accounts.oauth2.initTokenClient({
        client_id: activeClientId,
        scope: SCOPES,
        callback: async (tokenResponse: any) => {
          setIsSigningIn(false);
          if (tokenResponse.error) {
            console.warn('Google Sign-In notice:', tokenResponse.error);
            if (
              tokenResponse.error !== 'interaction_required' &&
              tokenResponse.error !== 'immediate_failed'
            ) {
              onErrorRef.current(
                `Google Sign-In Error: ${tokenResponse.error_description || tokenResponse.error}`
              );
            }
            onLoadingChangeRef.current(false);
            setIsAuthRestoring(false);
            return;
          }
          if (tokenResponse.access_token) {
            persistTokenSession(tokenResponse);
            setIsAuthRestoring(false);
            if (onTokenAuthenticatedRef.current) {
              onTokenAuthenticatedRef.current();
            } else {
              onSessionReadyRef.current();
            }
          }
        },
      });

      const savedTokenStr = localStorage.getItem('gdrive_oauth_token');
      const savedRefreshToken = localStorage.getItem('gdrive_refresh_token');
      const wasLoggedIn = localStorage.getItem('gdrive_logged_in') === 'true';

      if (wasLoggedIn) {
        let needsRefresh = true;
        if (savedTokenStr) {
          try {
            const parsed = JSON.parse(savedTokenStr);
            if (parsed?.expires_at && parsed.expires_at > Date.now() + 180000) {
              needsRefresh = false;
            }
          } catch {}
        }
        if (needsRefresh) {
          if (savedRefreshToken) {
            console.log('[Nebula Auth] Performing offline session refresh on startup');
            refreshAccessTokenRef.current();
          } else if (window.tokenClient) {
            console.log('[Nebula Auth] Performing silent session renewal on startup');
            window.tokenClient.requestAccessToken({ prompt: '' });
          } else {
            setIsAuthRestoring(false);
            onLoadingChangeRef.current(false);
          }
        }
      } else if (!savedTokenStr && !savedRefreshToken) {
        onLoadingChangeRef.current(false);
        setIsAuthRestoring(false);
      }
    } catch (err) {
      console.error('Error initializing authentication clients', err);
      onErrorRef.current('Failed to initialize Google Sign-In. Check your Client ID configuration.');
      onLoadingChangeRef.current(false);
      setIsAuthRestoring(false);
      setIsSigningIn(false);
    }
  }, [isGapiLoaded, isGsiLoaded, activeClientId, hasClientSecret, persistTokenSession]);

  const handleLogin = useCallback(() => {
    setIsSigningIn(true);
    onErrorRef.current(null);
    if (hasClientSecret && window.codeClient) {
      window.codeClient.requestCode();
    } else if (window.tokenClient) {
      if (!window.gapi?.client?.getToken()) {
        window.tokenClient.requestAccessToken({ prompt: 'consent' });
      } else {
        window.tokenClient.requestAccessToken({ prompt: '' });
      }
    } else {
      onErrorRef.current('Google Sign-In is initializing. Please click again in a moment.');
      setIsSigningIn(false);
    }
  }, [hasClientSecret]);

  const handleLogout = useCallback(() => {
    if (tokenRefreshTimeoutRef.current) clearTimeout(tokenRefreshTimeoutRef.current);

    localStorage.removeItem('gdrive_oauth_token');
    localStorage.removeItem('gdrive_refresh_token');
    localStorage.removeItem('gdrive_logged_in');
    document.cookie = 'gdrive_token=; max-age=0; path=/; SameSite=Lax';
    document.cookie = 'gdrive_refresh_token=; max-age=0; path=/; SameSite=Lax';

    fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});

    const token = window.gapi?.client?.getToken();
    if (token) {
      try {
        window.google?.accounts?.oauth2?.revoke(token.access_token, () => {});
      } catch (e) {
        console.error('Error revoking token:', e);
      }
      window.gapi.client.setToken(null);
    }

    setIsSignedIn(false);
    setIsAuthRestoring(false);
    setIsSigningIn(false);
    onLoadingChangeRef.current(false);
    onErrorRef.current(null);
    onLogoutCompleteRef.current();
  }, []);

  return {
    isSignedIn,
    isAuthRestoring,
    isSigningIn,
    configError,
    refreshAccessToken,
    handleLogin,
    handleLogout,
  };
}
