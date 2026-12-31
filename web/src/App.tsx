import { useCallback, useEffect, useRef, useState } from 'react';
import { SourcesScreen } from './screens/SourcesScreen';
import { RadioProvider } from './providers/radioProvider';
import { JellyfinProvider } from './providers/jellyfinProvider';
import { SubsonicProvider } from './providers/subsonicProvider';
import { AppleMusicProvider } from './providers/appleMusicProvider';
import {
  clearProviderConfig,
  loadProviderConfig,
  saveProviderConfig,
  saveActiveProvider,
  isValidAppleConfig,
  isValidJellyfinConfig,
  isValidSubsonicConfig,
  isValidRadioPrefs,
} from './providers/storage';
import {
  ENABLED_PROVIDERS,
  IS_APPSTORE_EDITION,
  PROVIDER_DISPLAY_NAMES,
  type MusicProviderAdapter,
  type MusicProviderId,
  type ProviderCallbacks,
} from './providers/types';
import { MiniPlayerBar } from './components/MiniPlayerBar';
import { SidebarRail } from './components/SidebarRail';
import {
  DEMO_ALBUMS,
  DEMO_DEVICES,
  DEMO_LYRICS,
  DEMO_PLAYBACK,
  DEMO_PLAYLISTS,
  DEMO_TRACKS,
  DEMO_USER,
} from './data/demoData';
import {
  findNextFocusTarget,
  focusElement,
  getFocusableElements,
  isTextInputFocused,
  pickInitialFocus,
  type NavDirection,
} from './navigation/spatialNav';
import { CollectionDetailScreen } from './screens/CollectionDetailScreen';
import { HomeScreen } from './screens/HomeScreen';
import { LibraryScreen } from './screens/LibraryScreen';
import { NowPlayingScreen } from './screens/NowPlayingScreen';
import { OnboardingScreen } from './screens/OnboardingScreen';
import { SearchScreen } from './screens/SearchScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { SpotifyApiClient, SpotifySessionInvalidatedError } from './spotify/api';
import {
  buildAuthorizeUrl,
  clearAuthSession,
  clearPendingPkce,
  exchangeCodeForTokens,
  generateCodeChallenge,
  generateCodeVerifier,
  generateStateToken,
  getPairingInfo,
  isValidAuthPayload,
  loadAuthSession,
  loadDeviceName,
  loadPendingPkce,
  postBridgeMessage,
  saveAuthSession,
  saveDeviceName,
  savePendingPkce,
} from './spotify/auth';
import { SpotifyPlayerEngine, collectStaticDiagnostics } from './spotify/playerEngine';
import { clearLyricsCache, fetchTrackLyrics, type TrackLyrics } from './spotify/lyrics';
import type {
  AuthSession,
  CollectionRef,
  NavSection,
  PairingInfo,
  PlaybackState,
  PlayerDiagnostics,
  RepeatMode,
  SpotifyAlbum,
  SpotifyDevice,
  SpotifyPlaylistSummary,
  SpotifySearchResults,
  SpotifyTrack,
  SpotifyUserProfile,
} from './spotify/types';
import { extractAmbientColor, rgbToCss, type RgbColor } from './utils/ambientColor';

interface ToastState {
  message: string;
  tone: 'info' | 'ok' | 'error';
}

type Source = 'none' | 'demo' | MusicProviderId;
type AdapterId = Exclude<MusicProviderId, 'spotify'>;

function initialSource(session: AuthSession | null): Source {
  let saved: unknown = window.__VEGA_BRIDGE__?.activeProvider;
  if (saved == null && !window.ReactNativeWebView?.postMessage) {
    try {
      saved = JSON.parse(localStorage.getItem('vegapulse_provider_active_v1') ?? 'null');
    } catch {
      return 'none';
    }
  }
  const id = ENABLED_PROVIDERS.find((provider) => provider === saved);
  if (saved == null || id === 'spotify') {
    return session && !IS_APPSTORE_EDITION ? 'spotify' : 'none';
  }
  return id && (id === 'radio' || loadProviderConfig(id)) ? id : 'none';
}

function createAdapter(id: AdapterId, callbacks: ProviderCallbacks): MusicProviderAdapter {
  if (id === 'radio') return new RadioProvider(callbacks);
  if (id === 'jellyfin') {
    const config = loadProviderConfig(id);
    if (config) return new JellyfinProvider(config, callbacks);
  } else if (id === 'subsonic') {
    const config = loadProviderConfig(id);
    if (config) return new SubsonicProvider(config, callbacks);
  } else if (!IS_APPSTORE_EDITION && id === 'apple') {
    const config = loadProviderConfig(id);
    if (config) return new AppleMusicProvider(config, callbacks);
  }
  throw new Error('Reconnect this source to start listening.');
}

export function App() {
  const [session, setSession] = useState<AuthSession | null>(() =>
    IS_APPSTORE_EDITION ? null : loadAuthSession(),
  );
  const [accountEpoch, setAccountEpoch] = useState(0);
  const [activeSource, setActiveSource] = useState<Source>(() => initialSource(session));
  const demoMode = activeSource === 'demo';
  const activeProvider = activeSource === 'none' || activeSource === 'demo' ? null : activeSource;
  const providerLabel = activeProvider ? PROVIDER_DISPLAY_NAMES[activeProvider] : demoMode ? 'Preview' : '';
  const adapterRef = useRef<MusicProviderAdapter | null>(null);
  const [audioLevel, setAudioLevel] = useState(0);
  const [activeSection, setActiveSection] = useState<NavSection>('home');
  const collectionGenRef = useRef(0);
  const [selectedCollection, setSelectedCollection] = useState<CollectionRef | null>(null);
  const [collectionTracks, setCollectionTracks] = useState<SpotifyTrack[]>([]);
  const [collectionLoading, setCollectionLoading] = useState(false);

  const [user, setUser] = useState<SpotifyUserProfile | null>(null);
  const [playlists, setPlaylists] = useState<SpotifyPlaylistSummary[]>([]);
  const [albums, setAlbums] = useState<SpotifyAlbum[]>([]);
  const [recentTracks, setRecentTracks] = useState<SpotifyTrack[]>([]);
  const [likedTracks, setLikedTracks] = useState<SpotifyTrack[]>([]);
  const [devices, setDevices] = useState<SpotifyDevice[]>([]);
  const [queue, setQueue] = useState<SpotifyTrack[]>([]);
  const [playback, setPlayback] = useState<PlaybackState | null>(null);
  const [displayPositionMs, setDisplayPositionMs] = useState(0);
  const [currentLiked, setCurrentLiked] = useState(false);

  const [deviceName, setDeviceName] = useState<string>(() => loadDeviceName());
  const [pairing, setPairing] = useState<PairingInfo>(() => getPairingInfo());
  const [diagnostics, setDiagnostics] = useState<PlayerDiagnostics>(() => collectStaticDiagnostics());
  const [ambientColor, setAmbientColor] = useState<RgbColor>({ r: 29, g: 185, b: 84 });
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [lyrics, setLyrics] = useState<TrackLyrics | null>(null);
  const [lyricsLoading, setLyricsLoading] = useState(false);
  const [ambientMode, setAmbientMode] = useState(false);
  const [npDrawerOpen, setNpDrawerOpen] = useState(false);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const ambientModeRef = useRef(false);
  ambientModeRef.current = ambientMode;
  const lastFocusHintRef = useRef<{
    id?: string;
    ariaLabel?: string;
    focusKey?: string;
    text?: string;
  } | null>(null);
  const ambientRestoreTimerRef = useRef<number | null>(null);
  const ambientIdleTimerRef = useRef<number | null>(null);
  const canAutoAmbientRef = useRef(false);
  const currentTrack = playback?.track ?? null;
  const currentTrackRef = useRef<SpotifyTrack | null>(currentTrack);
  currentTrackRef.current = currentTrack;

  const apiRef = useRef<SpotifyApiClient | null>(null);
  const engineRef = useRef<SpotifyPlayerEngine | null>(null);
  const sessionRef = useRef<AuthSession | null>(session);
  sessionRef.current = session;
  const deviceNameRef = useRef<string>(deviceName);
  deviceNameRef.current = deviceName;
  const sessionGenRef = useRef(0);
  const audioActivatedRef = useRef(false);
  const audioActivatingRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);
  const mainRef = useRef<HTMLDivElement | null>(null);

  const isAuthenticated = activeSource === 'spotify' && Boolean(session);

  const resetAccountState = useCallback(() => {
    setToast(null);
    setAuthBusy(false);
    setAuthError(null);
    setDiagnostics(collectStaticDiagnostics());
    setUser(null);
    setPlaylists([]);
    setAlbums([]);
    setRecentTracks([]);
    setLikedTracks([]);
    setDevices([]);
    setQueue([]);
    setPlayback(null);
    setDisplayPositionMs(0);
    setCurrentLiked(false);
    setSelectedCollection(null);
    setCollectionTracks([]);
    setCollectionLoading(false);
    setAmbientColor({ r: 29, g: 185, b: 84 });
    setLyrics(null);
    setLyricsLoading(false);
    setAmbientMode(false);
    setNpDrawerOpen(false);
    clearLyricsCache();
  }, []);

  const showToast = useCallback((message: string, tone: 'info' | 'ok' | 'error' = 'info') => {
    setToast({ message, tone });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3500);
  }, []);

  const switchToProvider = useCallback(
    (id: Source, auth?: AuthSession) => {
      if (id !== 'none' && id !== 'demo' && !ENABLED_PROVIDERS.includes(id)) return;
      sessionGenRef.current += 1;
      adapterRef.current?.destroy();
      adapterRef.current = null;
      apiRef.current?.invalidate();
      apiRef.current = null;
      engineRef.current?.destroy();
      engineRef.current = null;
      resetAccountState();
      if (auth) {
        sessionRef.current = auth;
        saveAuthSession(auth);
        setSession(auth);
      }
      if (id !== 'none' && id !== 'demo') saveActiveProvider(id);
      setActiveSource(id);
      setAccountEpoch((prev) => prev + 1);
      setActiveSection('home');
    },
    [resetAccountState],
  );

  const loadProviderHome = useCallback(
    async (adapter: MusicProviderAdapter) => {
      try {
        const data = await adapter.loadHomeData();
        if (adapterRef.current !== adapter) return;
        setUser(data.user);
        setPlaylists(data.playlists);
        setAlbums(data.albums);
        setRecentTracks(data.recentTracks);
        setLikedTracks(data.likedTracks);
      } catch (err) {
        if (adapterRef.current === adapter)
          showToast(err instanceof Error ? err.message : 'Unable to load library', 'error');
      }
    },
    [showToast],
  );

  useEffect(() => {
    if (!activeProvider || activeProvider === 'spotify') return;
    const gen = ++sessionGenRef.current;
    try {
      const adapter = createAdapter(activeProvider, {
        onPlayback: (state) => {
          if (gen === sessionGenRef.current) setPlayback(state);
        },
        onQueue: (tracks) => {
          if (gen === sessionGenRef.current) setQueue(tracks);
        },
        onError: (message) => {
          if (gen === sessionGenRef.current) showToast(message, 'error');
        },
      });
      adapterRef.current = adapter;
      void loadProviderHome(adapter);
      return () => {
        if (adapterRef.current === adapter) {
          sessionGenRef.current += 1;
          adapterRef.current = null;
          adapter.destroy();
        }
      };
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to connect', 'error');
    }
  }, [activeProvider, accountEpoch, loadProviderHome, showToast]);

  useEffect(() => {
    const adapter = adapterRef.current;
    adapter?.setAnalyserActive(ambientMode);
    if (!ambientMode || !adapter?.supportsAudioAnalysis) return;
    let frame = 0;
    let last = 0;
    let level = 0;
    function sample(now: number) {
      if (!adapter || adapterRef.current !== adapter) return;
      if (now - last >= 40) {
        last = now;
        const value = adapter.getAudioLevel();
        const raw = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
        level += (raw - level) * (raw > level ? 0.45 : 0.2);
        if (level < 0.005) level = 0;
        setAudioLevel(Math.round(level * 100) / 100);
      }
      frame = window.requestAnimationFrame(sample);
    }
    frame = window.requestAnimationFrame(sample);
    return () => {
      window.cancelAnimationFrame(frame);
      adapter.setAnalyserActive(false);
      setAudioLevel(0);
    };
  }, [ambientMode, activeSource]);

  const ensureAudioActivated = useCallback(() => {
    const engine = engineRef.current;
    if (!engine || !engine.isReady() || audioActivatedRef.current || audioActivatingRef.current) {
      return;
    }
    audioActivatingRef.current = true;
    void engine
      .activateAudio()
      .then((ok) => {
        if (ok && engineRef.current === engine) {
          audioActivatedRef.current = true;
        }
      })
      .finally(() => {
        audioActivatingRef.current = false;
      });
  }, []);

  const refreshConnectInfo = useCallback(async () => {
    if (demoMode) {
      setDevices(DEMO_DEVICES);
      setQueue(DEMO_TRACKS.slice(1));
      return;
    }
    const api = apiRef.current;
    if (!api || api.getRateLimitRemainingMs() > 0) return;
    const gen = sessionGenRef.current;
    try {
      const [devs, q] = await Promise.all([api.getDevices(), api.getQueue()]);
      if (gen !== sessionGenRef.current) return;
      setDevices(devs);
      setQueue(q.queue ?? []);
    } catch {
      // Ignore transient connect poll errors
    }
  }, [demoMode]);

  const loadLibraryData = useCallback(
    async (api: SpotifyApiClient, gen: number) => {
      try {
        const [me, pls, savedAlbums, recent, savedTracks, state] = await Promise.all([
          api.getMe(),
          api.getPlaylists(30),
          api.getSavedAlbums(30),
          api.getRecentlyPlayed(24),
          api.getSavedTracks(50),
          api.getPlaybackState().catch(() => null),
        ]);
        if (gen !== sessionGenRef.current) return;
        setUser(me);
        setPlaylists(pls);
        setAlbums(savedAlbums);
        setRecentTracks(recent);
        setLikedTracks(savedTracks);
        setPlayback(state);
      } catch (err) {
        if (err instanceof SpotifySessionInvalidatedError || gen !== sessionGenRef.current) return;
        const msg = err instanceof Error ? err.message : 'Unable to load Spotify library';
        showToast(msg, 'error');
      }
    },
    [showToast],
  );

  // Complete PKCE callback strictly requiring matching state BEFORE inspecting error or code
  const completeOAuthCode = useCallback(
    async (payload: { code?: string; state?: string; error?: string }) => {
      if (IS_APPSTORE_EDITION) return;
      const pending = loadPendingPkce();
      if (!pending) {
        setAuthError('Missing PKCE session state. Please start sign in again.');
        setAuthBusy(false);
        return;
      }
      if (!payload.state || payload.state !== pending.state) {
        setAuthError('OAuth state mismatch. Please retry sign in.');
        clearPendingPkce();
        setAuthBusy(false);
        return;
      }
      if (payload.error) {
        clearPendingPkce();
        setAuthError(`Spotify authorization denied: ${payload.error}`);
        setAuthBusy(false);
        return;
      }
      if (!payload.code) {
        clearPendingPkce();
        setAuthError('Missing authorization code in Spotify callback.');
        setAuthBusy(false);
        return;
      }

      const gen = sessionGenRef.current;
      setAuthBusy(true);
      setAuthError(null);
      try {
        const nextSession = await exchangeCodeForTokens({
          clientId: pending.clientId,
          code: payload.code,
          codeVerifier: pending.verifier,
        });
        if (gen !== sessionGenRef.current) return;
        clearPendingPkce();
        switchToProvider('spotify', nextSession);
        showToast('Paired with Spotify', 'ok');
      } catch (err) {
        if (gen !== sessionGenRef.current) return;
        const msg = err instanceof Error ? err.message : 'Failed to exchange Spotify token';
        setAuthError(msg);
      } finally {
        if (gen === sessionGenRef.current) setAuthBusy(false);
      }
    },
    [switchToProvider, showToast],
  );

  useEffect(() => {
    postBridgeMessage('READY');

    window.__onVegaProviderPaired = (payload) => {
      if (!payload || !ENABLED_PROVIDERS.includes(payload.provider)) return;
      const { provider, auth } = payload;
      if (provider === 'spotify' && isValidAuthPayload(auth)) {
        switchToProvider(provider, auth);
      } else {
        if (provider === 'apple' && isValidAppleConfig(auth)) saveProviderConfig(provider, auth);
        else if (provider === 'jellyfin' && isValidJellyfinConfig(auth)) saveProviderConfig(provider, auth);
        else if (provider === 'subsonic' && isValidSubsonicConfig(auth)) saveProviderConfig(provider, auth);
        else if (provider === 'radio' && isValidRadioPrefs(auth)) saveProviderConfig(provider, auth);
        else return;
        switchToProvider(provider);
      }
      setPairing((prev) => ({ ...prev, pin: null, expiresAtMs: null }));
    };

    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const state = params.get('state');
    const error = params.get('error');
    if (!IS_APPSTORE_EDITION && (code || error)) {
      window.history.replaceState({}, document.title, window.location.pathname);
      void completeOAuthCode({
        code: code ?? undefined,
        state: state ?? undefined,
        error: error ?? undefined,
      });
    }

    window.__onSpotifyOAuthCallback = (payload) => {
      if (!IS_APPSTORE_EDITION) void completeOAuthCode(payload);
    };

    window.__onVegaAuthUpdated = (nextAuth) => {
      if (!IS_APPSTORE_EDITION && isValidAuthPayload(nextAuth)) {
        switchToProvider('spotify', nextAuth);
        setPairing((prev) => ({ ...prev, pin: null, expiresAtMs: null }));
        showToast('Spotify paired from companion device', 'ok');
      }
    };

    window.__onVegaPairingUpdated = (nextPairing) => {
      setPairing((prev) => ({
        ...prev,
        pin: nextPairing.pin,
        expiresAtMs: nextPairing.expiresAtMs ?? null,
      }));
    };

    window.__onVegaHostError = (message) => {
      showToast(message, 'error');
    };

    return () => {
      delete window.__onVegaProviderPaired;
      delete window.__onSpotifyOAuthCallback;
      delete window.__onVegaAuthUpdated;
      delete window.__onVegaPairingUpdated;
      delete window.__onVegaHostError;
    };
  }, [completeOAuthCode, switchToProvider, showToast]);

  // Initialize Spotify API client & Web Playback SDK when authenticated or account epoch changes
  useEffect(() => {
    if (IS_APPSTORE_EDITION) return;
    const activeSession = sessionRef.current;
    if (!isAuthenticated || !activeSession) {
      audioActivatedRef.current = false;
      audioActivatingRef.current = false;
      return;
    }

    const gen = sessionGenRef.current + 1;
    sessionGenRef.current = gen;
    audioActivatedRef.current = false;
    audioActivatingRef.current = false;

    const api = new SpotifyApiClient(activeSession, (updated) => {
      if (gen === sessionGenRef.current) {
        sessionRef.current = updated;
        setSession(updated);
      }
    });
    apiRef.current = api;
    void loadLibraryData(api, gen);

    const engine = new SpotifyPlayerEngine(deviceNameRef.current, {
      getAccessToken: () => api.getValidAccessToken(false),
      onDiagnostics: (nextDiag) => {
        if (gen !== sessionGenRef.current) return;
        setDiagnostics({
          ...nextDiag,
          tokenExpiresAt: api.getSession().expiresAt,
        });
      },
      onLocalState: (localState) => {
        if (gen === sessionGenRef.current && localState) {
          setPlayback(localState);
        }
      },
      onAutoplayFailed: () => {
        if (gen !== sessionGenRef.current) return;
        audioActivatedRef.current = false;
        showToast('Press Play on the TV remote to activate audio', 'info');
      },
    });
    engineRef.current = engine;
    void engine.initialize();

    const pollId = window.setInterval(() => {
      if (gen !== sessionGenRef.current || api.getRateLimitRemainingMs() > 0) {
        return;
      }
      void api
        .getPlaybackState()
        .then((remote) => {
          if (gen !== sessionGenRef.current) return;
          if (remote) {
            setPlayback(remote);
          } else {
            const localId = engineRef.current?.getDeviceId();
            setPlayback((prev) => (localId && prev?.device?.id === localId && prev.isPlaying ? prev : null));
          }
        })
        .catch(() => {});
    }, 5000);

    return () => {
      window.clearInterval(pollId);
      if (apiRef.current === api) {
        api.invalidate();
        apiRef.current = null;
      }
      if (engineRef.current === engine) {
        engine.destroy();
        engineRef.current = null;
      }
    };
  }, [accountEpoch, isAuthenticated, loadLibraryData, showToast]);

  // Sync updated access token into existing API client without recreating player
  useEffect(() => {
    if (session && apiRef.current) {
      apiRef.current.updateSession(session);
    }
  }, [session]);

  const enterDemoMode = useCallback(() => {
    switchToProvider('demo');
    setUser(DEMO_USER);
    setPlaylists(DEMO_PLAYLISTS);
    setAlbums(DEMO_ALBUMS);
    setRecentTracks(DEMO_TRACKS);
    setLikedTracks(DEMO_TRACKS);
    setDevices(DEMO_DEVICES);
    setQueue(DEMO_TRACKS.slice(1));
    setPlayback({ ...DEMO_PLAYBACK, updatedAt: Date.now() });
  }, [switchToProvider]);

  // Smooth 250ms playback progress interpolation
  useEffect(() => {
    if (!playback || playback.track?.audioQuality?.isLive) {
      setDisplayPositionMs(0);
      return;
    }
    const updatePosition = () => {
      if (!playback.isPlaying) {
        setDisplayPositionMs(playback.progressMs);
        return;
      }
      const elapsed = Date.now() - playback.updatedAt;
      const duration = playback.durationMs || playback.track?.duration_ms || 0;
      setDisplayPositionMs(
        duration > 0 ? Math.min(duration, playback.progressMs + elapsed) : playback.progressMs + elapsed,
      );
    };
    updatePosition();
    const timer = window.setInterval(updatePosition, 250);
    return () => window.clearInterval(timer);
  }, [playback]);

  // Extract album-art ambient glow color safely (handles episodes without album)
  const currentArtUrl = playback?.track?.album?.images?.[0]?.url;
  useEffect(() => {
    let cancelled = false;
    void extractAmbientColor(currentArtUrl).then((color) => {
      if (!cancelled) setAmbientColor(color);
    });
    return () => {
      cancelled = true;
    };
  }, [currentArtUrl]);

  const clearAmbientIdleTimer = useCallback(() => {
    if (ambientIdleTimerRef.current !== null) {
      window.clearTimeout(ambientIdleTimerRef.current);
      ambientIdleTimerRef.current = null;
    }
  }, []);

  const enterAmbientMode = useCallback(() => {
    clearAmbientIdleTimer();
    if (ambientRestoreTimerRef.current !== null) {
      window.clearTimeout(ambientRestoreTimerRef.current);
      ambientRestoreTimerRef.current = null;
    }
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) {
      lastFocusHintRef.current = {
        id: active.id || undefined,
        ariaLabel: active.getAttribute('aria-label') || undefined,
        focusKey: active.getAttribute('data-focus-key') || undefined,
        text: active.textContent?.trim() || undefined,
      };
    } else {
      lastFocusHintRef.current = null;
    }
    ambientModeRef.current = true;
    setAmbientMode(true);
  }, [clearAmbientIdleTimer]);

  const scheduleAmbientIdleTimer = useCallback(() => {
    clearAmbientIdleTimer();
    if (!canAutoAmbientRef.current || ambientModeRef.current) {
      return;
    }
    ambientIdleTimerRef.current = window.setTimeout(() => {
      ambientIdleTimerRef.current = null;
      enterAmbientMode();
    }, 25_000);
  }, [clearAmbientIdleTimer, enterAmbientMode]);

  const exitAmbientMode = useCallback(() => {
    if (!ambientModeRef.current) {
      return;
    }
    ambientModeRef.current = false;
    setAmbientMode(false);
    scheduleAmbientIdleTimer();
    if (ambientRestoreTimerRef.current !== null) {
      window.clearTimeout(ambientRestoreTimerRef.current);
    }
    ambientRestoreTimerRef.current = window.setTimeout(() => {
      ambientRestoreTimerRef.current = null;
      const hint = lastFocusHintRef.current;
      lastFocusHintRef.current = null;
      const root = mainRef.current || document;
      const allFocusable = Array.from(root.querySelectorAll<HTMLElement>('[data-focusable="true"]')).filter(
        (el) => !el.hasAttribute('disabled') && el.getAttribute('aria-disabled') !== 'true',
      );
      let target: HTMLElement | null = null;
      if (hint) {
        if (hint.id) {
          target = allFocusable.find((el) => el.id === hint.id) ?? null;
        }
        if (!target && hint.ariaLabel) {
          target = allFocusable.find((el) => el.getAttribute('aria-label') === hint.ariaLabel) ?? null;
        }
        if (!target && hint.focusKey) {
          target = allFocusable.find((el) => el.getAttribute('data-focus-key') === hint.focusKey) ?? null;
        }
        if (!target && hint.text) {
          target = allFocusable.find((el) => el.textContent?.trim() === hint.text) ?? null;
        }
      }
      const next = target ?? pickInitialFocus(root);
      if (next) {
        focusElement(next);
      }
    }, 20);
  }, [scheduleAmbientIdleTimer]);

  useEffect(() => {
    return () => {
      clearAmbientIdleTimer();
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (ambientRestoreTimerRef.current !== null) {
        window.clearTimeout(ambientRestoreTimerRef.current);
      }
    };
  }, [clearAmbientIdleTimer]);

  // Fetch synced lyrics only when Now Playing is visible
  const currentTrackKey = currentTrack?.uri || currentTrack?.id || '';
  const hasTrack = Boolean(currentTrackKey);
  useEffect(() => {
    const track = currentTrackRef.current;
    if (activeSection !== 'now-playing' || !track) {
      return;
    }
    if (demoMode) {
      setLyrics(DEMO_LYRICS[track.id] ?? null);
      setLyricsLoading(false);
      return;
    }
    if (track.mediaType === 'episode' || track.audioQuality?.isLive || activeSource === 'radio') {
      setLyrics(null);
      setLyricsLoading(false);
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    setLyrics(null);
    setLyricsLoading(true);
    const lookup = async () => {
      const native = await adapterRef.current?.getTrackLyrics?.(track, controller.signal).catch(() => null);
      if (native || controller.signal.aborted) return native ?? null;
      return fetchTrackLyrics(track, { signal: controller.signal });
    };
    void lookup()
      .catch(() => null)
      .then((result) => {
        if (!cancelled) {
          setLyrics(result);
          setLyricsLoading(false);
        }
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [activeSection, currentTrackKey, demoMode, activeSource]);

  // Clear Ambient Mode if leaving Now Playing or losing active track
  useEffect(() => {
    if (
      !hasTrack ||
      activeSection !== 'now-playing' ||
      Boolean(selectedCollection) ||
      activeSource === 'none'
    ) {
      if (ambientModeRef.current) {
        exitAmbientMode();
      }
    }
  }, [activeSection, activeSource, exitAmbientMode, hasTrack, selectedCollection]);

  // Auto-enter Living-Room Ambient Mode after 25s of idle playback on Now Playing
  const canAutoAmbient =
    activeSource !== 'none' &&
    activeSection === 'now-playing' &&
    hasTrack &&
    Boolean(playback?.isPlaying) &&
    !selectedCollection &&
    !npDrawerOpen;
  canAutoAmbientRef.current = canAutoAmbient;

  useEffect(() => {
    if (!canAutoAmbient) {
      clearAmbientIdleTimer();
      return;
    }
    scheduleAmbientIdleTimer();
    const handleActivity = () => {
      if (ambientModeRef.current) {
        exitAmbientMode();
      } else {
        scheduleAmbientIdleTimer();
      }
    };
    const onPointerDown = () => handleActivity();
    const onPointerMove = (e: MouseEvent) => {
      const prev = lastPointerRef.current;
      if (prev && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 8) {
        return;
      }
      lastPointerRef.current = { x: e.clientX, y: e.clientY };
      handleActivity();
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('mousemove', onPointerMove);
    return () => {
      clearAmbientIdleTimer();
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('mousemove', onPointerMove);
    };
  }, [canAutoAmbient, clearAmbientIdleTimer, exitAmbientMode, scheduleAmbientIdleTimer]);

  // Sync liked status for current track using Feb 2026 /me/library/contains
  useEffect(() => {
    const track = playback?.track;
    if (!track || track.mediaType === 'episode') {
      setCurrentLiked(false);
      return;
    }
    if (demoMode || adapterRef.current) {
      setCurrentLiked(likedTracks.some((t) => t.id === track.id));
      return;
    }
    const api = apiRef.current;
    if (!api || api.getRateLimitRemainingMs() > 0) return;
    const gen = sessionGenRef.current;
    void api
      .checkSavedTracks([track.uri])
      .then((res) => {
        if (gen === sessionGenRef.current) setCurrentLiked(Boolean(res[0]));
      })
      .catch(() => {});
  }, [demoMode, likedTracks, playback?.track?.id, playback?.track?.uri, playback?.track?.mediaType]);

  // Focus initial item when screen switches (never steal focus on background token refresh)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const container = mainRef.current || document;
      const next = pickInitialFocus(container);
      if (next) focusElement(next);
    }, 60);
    return () => window.clearTimeout(timer);
  }, [activeSection, selectedCollection, activeSource, collectionLoading]);

  const handleOpenCollection = useCallback(
    async (collection: CollectionRef) => {
      const request = ++collectionGenRef.current;
      setSelectedCollection(collection);
      if (demoMode) {
        setCollectionTracks(DEMO_TRACKS);
        setCollectionLoading(false);
        return;
      }
      const api = apiRef.current;
      const adapter = adapterRef.current;
      const gen = sessionGenRef.current;
      const current = () => gen === sessionGenRef.current && request === collectionGenRef.current;
      setCollectionLoading(true);
      setCollectionTracks([]);
      try {
        let tracks: SpotifyTrack[] = [];
        if (adapter) {
          tracks = await adapter.loadCollectionTracks(collection);
          if (current() && collection.kind === 'liked') setLikedTracks(tracks);
        } else if (!api) return;
        else if (collection.kind === 'liked') {
          tracks = await api.getSavedTracks(50);
          if (current()) setLikedTracks(tracks);
        } else if (collection.kind === 'playlist') {
          tracks = await api.getPlaylistItems(collection.id, 50);
        } else if (collection.kind === 'album') {
          const album = albums.find((a) => a.id === collection.id) ?? {
            id: collection.id,
            name: collection.title,
            uri: collection.uri || `spotify:album:${collection.id}`,
            images: collection.imageUrl ? [{ url: collection.imageUrl }] : [],
          };
          tracks = await api.getAlbumTracks(album, 50);
        }
        if (current()) setCollectionTracks(tracks);
      } catch (err) {
        if (!(err instanceof SpotifySessionInvalidatedError) && current()) {
          showToast(err instanceof Error ? err.message : 'Unable to load tracks', 'error');
        }
      } finally {
        if (current()) setCollectionLoading(false);
      }
    },
    [albums, demoMode, showToast],
  );

  const runCommand = useCallback(
    async (command: (adapter: MusicProviderAdapter) => Promise<void>) => {
      const adapter = adapterRef.current;
      const gen = sessionGenRef.current;
      if (!adapter) return;
      try {
        await command(adapter);
      } catch (err) {
        if (gen === sessionGenRef.current)
          showToast(err instanceof Error ? err.message : 'Playback failed', 'error');
      }
    },
    [showToast],
  );

  const handleTogglePlay = useCallback(async () => {
    if (adapterRef.current) return runCommand((adapter) => adapter.togglePlay());
    ensureAudioActivated();
    if (demoMode) {
      setPlayback((prev) =>
        prev
          ? {
              ...prev,
              isPlaying: !prev.isPlaying,
              progressMs: displayPositionMs,
              updatedAt: Date.now(),
            }
          : prev,
      );
      return;
    }
    const gen = sessionGenRef.current;
    try {
      const api = apiRef.current;
      const localId = engineRef.current?.getDeviceId();
      if (playback?.device?.id && playback.device.id === localId && engineRef.current) {
        await engineRef.current.togglePlay();
      } else if (api && playback) {
        const target = playback.device?.id ?? localId;
        if (playback.isPlaying) {
          await api.pause(target);
        } else {
          await api.play({ deviceId: target });
        }
      }
      if (gen !== sessionGenRef.current) return;
      setPlayback((prev) =>
        prev
          ? {
              ...prev,
              isPlaying: !prev.isPlaying,
              progressMs: displayPositionMs,
              updatedAt: Date.now(),
            }
          : prev,
      );
    } catch (err) {
      if (gen === sessionGenRef.current && !(err instanceof SpotifySessionInvalidatedError)) {
        showToast(err instanceof Error ? err.message : 'Playback command failed', 'error');
      }
    }
  }, [runCommand, demoMode, displayPositionMs, ensureAudioActivated, playback, showToast]);

  const handlePlayTrack = useCallback(
    async (track: SpotifyTrack, list?: SpotifyTrack[], contextUri?: string) => {
      ensureAudioActivated();
      if (demoMode) {
        const idx = list ? list.findIndex((t) => t.id === track.id) : 0;
        const nextQueue = list ? list.slice(Math.max(0, idx + 1)) : [];
        setPlayback({
          isPlaying: true,
          progressMs: 0,
          durationMs: track.duration_ms,
          shuffleState: playback?.shuffleState ?? false,
          repeatState: playback?.repeatState ?? 'off',
          track,
          device: DEMO_DEVICES[0],
          contextUri: contextUri ?? null,
          updatedAt: Date.now(),
        });
        setQueue(nextQueue);
        setActiveSection('now-playing');
        setSelectedCollection(null);
        return;
      }

      if (adapterRef.current) {
        const gen = sessionGenRef.current;
        return runCommand(async (adapter) => {
          await adapter.playTrack(track, list, contextUri);
          if (gen !== sessionGenRef.current) return;
          setActiveSection('now-playing');
          setSelectedCollection(null);
        });
      }
      const api = apiRef.current;
      if (!api) return;
      const gen = sessionGenRef.current;
      const targetDevice = engineRef.current?.getDeviceId() ?? playback?.device?.id ?? null;
      try {
        if (contextUri) {
          await api.play({
            deviceId: targetDevice,
            contextUri,
            offsetUri: track.uri,
          });
        } else {
          const uris = list && list.length > 0 ? list.map((t) => t.uri) : [track.uri];
          await api.play({
            deviceId: targetDevice,
            uris,
            offsetUri: track.uri,
          });
        }
        if (gen !== sessionGenRef.current) return;
        setPlayback({
          isPlaying: true,
          progressMs: 0,
          durationMs: track.duration_ms,
          shuffleState: playback?.shuffleState ?? false,
          repeatState: playback?.repeatState ?? 'off',
          track,
          device: targetDevice
            ? { id: targetDevice, name: deviceName, type: 'TV', is_active: true, volume_percent: 100 }
            : (playback?.device ?? null),
          contextUri: contextUri ?? null,
          updatedAt: Date.now(),
        });
        setActiveSection('now-playing');
        setSelectedCollection(null);
      } catch (err) {
        if (gen === sessionGenRef.current && !(err instanceof SpotifySessionInvalidatedError)) {
          showToast(err instanceof Error ? err.message : 'Unable to start track', 'error');
        }
      }
    },
    [runCommand, demoMode, deviceName, ensureAudioActivated, playback, showToast],
  );

  const handleNext = useCallback(async () => {
    if (adapterRef.current) return runCommand((adapter) => adapter.next());
    ensureAudioActivated();
    if (demoMode) {
      const idx = DEMO_TRACKS.findIndex((t) => t.id === playback?.track?.id);
      const nextTrack = DEMO_TRACKS[(idx + 1) % DEMO_TRACKS.length];
      await handlePlayTrack(nextTrack, DEMO_TRACKS);
      return;
    }
    const gen = sessionGenRef.current;
    const localId = engineRef.current?.getDeviceId();
    const targetDevice = playback?.device?.id ?? localId;
    try {
      if (playback?.device?.id && playback.device.id === localId && engineRef.current) {
        await engineRef.current.nextTrack();
      } else if (apiRef.current) {
        await apiRef.current.next(targetDevice);
      }
      if (gen !== sessionGenRef.current) return;
    } catch (err) {
      if (gen === sessionGenRef.current && !(err instanceof SpotifySessionInvalidatedError)) {
        showToast(err instanceof Error ? err.message : 'Skip failed', 'error');
      }
    }
  }, [runCommand, demoMode, ensureAudioActivated, handlePlayTrack, playback, showToast]);

  const handlePrevious = useCallback(async () => {
    if (adapterRef.current) return runCommand((adapter) => adapter.previous());
    ensureAudioActivated();
    if (demoMode) {
      const idx = DEMO_TRACKS.findIndex((t) => t.id === playback?.track?.id);
      const prevTrack = DEMO_TRACKS[(idx - 1 + DEMO_TRACKS.length) % DEMO_TRACKS.length];
      await handlePlayTrack(prevTrack, DEMO_TRACKS);
      return;
    }
    const gen = sessionGenRef.current;
    const localId = engineRef.current?.getDeviceId();
    const targetDevice = playback?.device?.id ?? localId;
    try {
      if (playback?.device?.id && playback.device.id === localId && engineRef.current) {
        await engineRef.current.previousTrack();
      } else if (apiRef.current) {
        await apiRef.current.previous(targetDevice);
      }
      if (gen !== sessionGenRef.current) return;
    } catch (err) {
      if (gen === sessionGenRef.current && !(err instanceof SpotifySessionInvalidatedError)) {
        showToast(err instanceof Error ? err.message : 'Previous failed', 'error');
      }
    }
  }, [runCommand, demoMode, ensureAudioActivated, handlePlayTrack, playback, showToast]);

  const handleSeekRelative = useCallback(
    async (deltaMs: number) => {
      if (adapterRef.current) return runCommand((adapter) => adapter.seekRelative(deltaMs));
      if (!playback?.track) return;
      const duration = playback.durationMs || playback.track.duration_ms;
      const nextPos = Math.max(0, Math.min(duration, displayPositionMs + deltaMs));
      setPlayback((prev) => (prev ? { ...prev, progressMs: nextPos, updatedAt: Date.now() } : prev));
      if (demoMode) return;
      try {
        const localId = engineRef.current?.getDeviceId();
        if (playback.device?.id && playback.device.id === localId && engineRef.current) {
          await engineRef.current.seek(nextPos);
        } else if (apiRef.current) {
          await apiRef.current.seek(nextPos, playback.device?.id ?? localId);
        }
      } catch {
        // Ignore seek failure
      }
    },
    [runCommand, demoMode, displayPositionMs, playback],
  );

  const handleToggleShuffle = useCallback(async () => {
    if (adapterRef.current) return runCommand((adapter) => adapter.toggleShuffle());
    if (!playback) return;
    const nextState = !playback.shuffleState;
    setPlayback((prev) => (prev ? { ...prev, shuffleState: nextState } : prev));
    if (demoMode || !apiRef.current) return;
    const gen = sessionGenRef.current;
    try {
      await apiRef.current.setShuffle(nextState, playback.device?.id);
      if (gen !== sessionGenRef.current) return;
    } catch (err) {
      if (gen === sessionGenRef.current && !(err instanceof SpotifySessionInvalidatedError)) {
        showToast(err instanceof Error ? err.message : 'Shuffle failed', 'error');
      }
    }
  }, [runCommand, demoMode, playback, showToast]);

  const handleCycleRepeat = useCallback(async () => {
    if (adapterRef.current) return runCommand((adapter) => adapter.cycleRepeat());
    if (!playback) return;
    const order: RepeatMode[] = ['off', 'context', 'track'];
    const nextMode = order[(order.indexOf(playback.repeatState) + 1) % order.length];
    setPlayback((prev) => (prev ? { ...prev, repeatState: nextMode } : prev));
    if (demoMode || !apiRef.current) return;
    const gen = sessionGenRef.current;
    try {
      await apiRef.current.setRepeat(nextMode, playback.device?.id);
      if (gen !== sessionGenRef.current) return;
    } catch (err) {
      if (gen === sessionGenRef.current && !(err instanceof SpotifySessionInvalidatedError)) {
        showToast(err instanceof Error ? err.message : 'Repeat failed', 'error');
      }
    }
  }, [runCommand, demoMode, playback, showToast]);

  const handleToggleLike = useCallback(async () => {
    const track = playback?.track;
    if (!track || track.mediaType === 'episode') return;
    if (adapterRef.current) {
      const gen = sessionGenRef.current;
      return runCommand(async (adapter) => {
        if (!adapter.toggleFavorite) return;
        const saved = await adapter.toggleFavorite(track, currentLiked);
        if (gen !== sessionGenRef.current) return;
        setLikedTracks((prev) => {
          const others = prev.filter((item) => item.id !== track.id);
          return saved ? [track, ...others] : others;
        });
        showToast(saved ? 'Added to favorites' : 'Removed from favorites', 'ok');
      });
    }
    const nextLiked = !currentLiked;
    setCurrentLiked(nextLiked);
    if (demoMode) {
      setLikedTracks((prev) =>
        nextLiked ? [track, ...prev.filter((t) => t.id !== track.id)] : prev.filter((t) => t.id !== track.id),
      );
      showToast(nextLiked ? 'Saved to Liked Songs' : 'Removed from Liked Songs', 'ok');
      return;
    }
    const api = apiRef.current;
    if (!api) return;
    const gen = sessionGenRef.current;
    try {
      if (nextLiked) {
        await api.saveTrack(track.uri);
        if (gen !== sessionGenRef.current) return;
        showToast('Saved to Liked Songs', 'ok');
      } else {
        await api.removeTrack(track.uri);
        if (gen !== sessionGenRef.current) return;
        showToast('Removed from Liked Songs', 'info');
      }
    } catch (err) {
      if (gen !== sessionGenRef.current) return;
      setCurrentLiked(!nextLiked);
      if (!(err instanceof SpotifySessionInvalidatedError)) {
        showToast(err instanceof Error ? err.message : 'Unable to update Liked Songs', 'error');
      }
    }
  }, [currentLiked, demoMode, playback?.track, showToast, runCommand]);

  const handleSelectDevice = useCallback(
    async (deviceId: string) => {
      if (demoMode) {
        setDevices((prev) => prev.map((d) => ({ ...d, is_active: d.id === deviceId })));
        const found = devices.find((d) => d.id === deviceId) ?? null;
        setPlayback((prev) => (prev ? { ...prev, device: found } : prev));
        showToast(`Switched to ${found?.name ?? 'device'}`, 'ok');
        return;
      }
      if (!apiRef.current) return;
      const gen = sessionGenRef.current;
      try {
        await apiRef.current.transferPlayback(deviceId, true);
        if (gen !== sessionGenRef.current) return;
        showToast('Playback transferred', 'ok');
        void refreshConnectInfo();
      } catch (err) {
        if (gen === sessionGenRef.current && !(err instanceof SpotifySessionInvalidatedError)) {
          showToast(err instanceof Error ? err.message : 'Transfer failed', 'error');
        }
      }
    },
    [demoMode, devices, refreshConnectInfo, showToast],
  );

  const handleSearch = useCallback(
    async (query: string): Promise<SpotifySearchResults> => {
      if (demoMode) {
        const q = query.toLowerCase();
        return {
          tracks: DEMO_TRACKS.filter(
            (t) =>
              t.name.toLowerCase().includes(q) ||
              t.album.name.toLowerCase().includes(q) ||
              t.artists.some((a) => a.name.toLowerCase().includes(q)),
          ),
          albums: DEMO_ALBUMS.filter((a) => a.name.toLowerCase().includes(q)),
          artists: [],
          playlists: DEMO_PLAYLISTS.filter((p) => p.name.toLowerCase().includes(q)),
        };
      }
      if (adapterRef.current) return adapterRef.current.search(query);
      if (!apiRef.current) {
        return { tracks: [], albums: [], artists: [], playlists: [] };
      }
      return apiRef.current.search(query, 10);
    },
    [demoMode],
  );

  const handleStartTvOAuth = useCallback(async (clientId: string) => {
    if (IS_APPSTORE_EDITION) return;
    const gen = sessionGenRef.current;
    setAuthBusy(true);
    setAuthError(null);
    try {
      const verifier = generateCodeVerifier();
      const challenge = await generateCodeChallenge(verifier);
      if (gen !== sessionGenRef.current) return;
      const state = generateStateToken();
      savePendingPkce({
        clientId,
        verifier,
        state,
        createdAt: Date.now(),
      });
      const url = buildAuthorizeUrl({ clientId, codeChallenge: challenge, state });
      if (window.ReactNativeWebView) {
        postBridgeMessage('START_OAUTH', { authorizeUrl: url });
        setAuthBusy(false);
      } else {
        window.location.href = url;
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Could not start OAuth flow');
      setAuthBusy(false);
    }
  }, []);

  const handleBackAction = useCallback(() => {
    if (ambientModeRef.current) {
      exitAmbientMode();
      return true;
    }
    if (selectedCollection) {
      setSelectedCollection(null);
      return true;
    }
    if (activeSection !== 'home') {
      setActiveSection('home');
      return true;
    }
    return false;
  }, [activeSection, exitAmbientMode, selectedCollection]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      ensureAudioActivated();
      const active = document.activeElement as HTMLElement | null;

      if (event.key === 'MediaPlayPause') {
        event.preventDefault();
        void handleTogglePlay();
        return;
      }
      if (event.key === 'MediaTrackNext') {
        event.preventDefault();
        void handleNext();
        return;
      }
      if (event.key === 'MediaTrackPrevious') {
        event.preventDefault();
        void handlePrevious();
        return;
      }
      if (ambientModeRef.current) {
        event.preventDefault();
        exitAmbientMode();
        return;
      }
      scheduleAmbientIdleTimer();
      if (event.key === 'Escape' || event.key === 'BrowserBack') {
        if (handleBackAction()) event.preventDefault();
        return;
      }
      if (event.key === 'Backspace' && !isTextInputFocused(active)) {
        if (handleBackAction()) event.preventDefault();
        return;
      }

      const directionMap: Record<string, NavDirection | undefined> = {
        ArrowUp: 'up',
        ArrowDown: 'down',
        ArrowLeft: 'left',
        ArrowRight: 'right',
      };
      const direction = directionMap[event.key];
      if (!direction) return;

      if (isTextInputFocused(active) && (direction === 'left' || direction === 'right')) {
        return;
      }

      const candidates = getFocusableElements(document);
      if (candidates.length === 0) return;

      event.preventDefault();
      if (!active || !candidates.includes(active)) {
        focusElement(pickInitialFocus(document));
        return;
      }
      const next = findNextFocusTarget(active, direction, candidates);
      if (next) focusElement(next);
    };

    window.addEventListener('keydown', onKeyDown);
    window.__onVegaMediaKey = (key: string) => {
      ensureAudioActivated();
      if (key === 'playpause') void handleTogglePlay();
      else if (key === 'skip_forward') void handleNext();
      else if (key === 'skip_backward') void handlePrevious();
      else if (key === 'back') handleBackAction();
      else if (key === 'menu') setActiveSection('now-playing');
    };

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      delete window.__onVegaMediaKey;
    };
  }, [
    ensureAudioActivated,
    exitAmbientMode,
    handleBackAction,
    handleNext,
    handlePrevious,
    handleTogglePlay,
    scheduleAmbientIdleTimer,
  ]);

  const disconnect = (id: MusicProviderId) => {
    if (id === 'spotify') {
      if (window.__VEGA_BRIDGE__) window.__VEGA_BRIDGE__.auth = null;
      sessionRef.current = null;
      clearAuthSession();
      clearPendingPkce();
      setSession(null);
      postBridgeMessage('ROTATE_PIN');
    } else {
      clearProviderConfig(id);
    }
    if (activeProvider === id) {
      switchToProvider('none');
      if (activeSection === 'sources') setActiveSection('sources');
    } else {
      showToast(`${PROVIDER_DISPLAY_NAMES[id]} disconnected`, 'ok');
    }
  };

  const updateStations = (change: (radio: RadioProvider) => void) => {
    const radio =
      adapterRef.current instanceof RadioProvider
        ? adapterRef.current
        : new RadioProvider({ onPlayback: () => {} });
    try {
      change(radio);
      if (radio === adapterRef.current) void loadProviderHome(radio);
      showToast('Stations updated', 'ok');
    } finally {
      if (radio !== adapterRef.current) radio.destroy();
    }
  };

  const setup = { pairing, onStartTvOAuth: handleStartTvOAuth, busy: authBusy, error: authError };
  const capabilities = {
    providerLabel,
    activeProvider,
    supportsFavorites: adapterRef.current?.supportsFavorites ?? activeProvider !== 'apple',
  };

  if (activeSource === 'none' && activeSection !== 'sources') {
    return (
      <>
        <OnboardingScreen
          {...setup}
          onRadio={() => switchToProvider('radio')}
          onSources={() => setActiveSection('sources')}
          onEnterDemo={enterDemoMode}
        />
        {toast && <div className={`toast-bar ${toast.tone}`}>{toast.message}</div>}
      </>
    );
  }

  const showMiniBar = Boolean(playback?.track) && activeSection !== 'now-playing';
  const ambientBg =
    activeSection === 'now-playing'
      ? `radial-gradient(circle at 24% 40%, ${rgbToCss(ambientColor, 0.42)} 0%, ${rgbToCss(ambientColor, 0.14)} 42%, rgba(8,10,12,0.98) 78%)`
      : `radial-gradient(circle at 18% 12%, ${rgbToCss(ambientColor, 0.2)} 0%, rgba(8,10,12,0.94) 55%)`;

  return (
    <div data-source={activeSource} className={`app-shell ${ambientMode ? 'ambient-active' : ''}`}>
      <div className="ambient-backdrop" style={{ background: ambientBg }} />
      <div className="ambient-vignette" />

      <SidebarRail
        activeSection={activeSection}
        diagnostics={diagnostics}
        providerLabel={providerLabel}
        spotifyActive={isAuthenticated}
        onSelect={(section) => {
          setSelectedCollection(null);
          setActiveSection(section);
          if (section === 'now-playing') void refreshConnectInfo();
        }}
      />

      <main className="main-viewport" ref={mainRef}>
        <div className={`screen-scroll ${showMiniBar ? 'has-mini-bar' : ''}`}>
          {selectedCollection && collectionLoading && !isAuthenticated ? (
            <div className="empty-state" role="status">
              Loading {selectedCollection.title} from {providerLabel}...
            </div>
          ) : selectedCollection ? (
            <CollectionDetailScreen
              collection={selectedCollection}
              tracks={collectionTracks}
              loading={collectionLoading}
              currentTrackId={playback?.track?.id ?? null}
              onBack={() => setSelectedCollection(null)}
              onPlayTrack={(track, _idx, list) =>
                void handlePlayTrack(
                  track,
                  list,
                  selectedCollection.kind === 'liked' ? undefined : selectedCollection.uri,
                )
              }
              onPlayAll={(shuffle) => {
                if (collectionTracks.length === 0) return;
                if (shuffle && !demoMode && apiRef.current) {
                  void apiRef.current.setShuffle(true, engineRef.current?.getDeviceId());
                } else if (shuffle && adapterRef.current && !playback?.shuffleState) {
                  void runCommand((adapter) => adapter.toggleShuffle());
                }
                const first = shuffle
                  ? collectionTracks[Math.floor(Math.random() * collectionTracks.length)]
                  : collectionTracks[0];
                void handlePlayTrack(
                  first,
                  collectionTracks,
                  selectedCollection.kind === 'liked' ? undefined : selectedCollection.uri,
                );
              }}
            />
          ) : activeSection === 'sources' ? (
            <SourcesScreen
              {...setup}
              activeProvider={activeProvider}
              spotifyConnected={Boolean(session)}
              onBack={() => setActiveSection('home')}
              onSwitch={switchToProvider}
              onDisconnect={disconnect}
              onConnectJellyfin={(config) => {
                saveProviderConfig('jellyfin', config);
                switchToProvider('jellyfin');
              }}
              onConnectSubsonic={(config) => {
                saveProviderConfig('subsonic', config);
                switchToProvider('subsonic');
              }}
              onConnectApple={(config) => {
                saveProviderConfig('apple', config);
                switchToProvider('apple');
              }}
              onAddStation={(name, url, genre) =>
                updateStations((radio) => radio.addCustomStation(name, url, genre))
              }
              onRemoveStation={(id) => updateStations((radio) => radio.removeCustomStation(id))}
            />
          ) : activeSection === 'home' ? (
            <HomeScreen
              {...capabilities}
              user={user}
              playlists={playlists}
              albums={albums}
              recentTracks={recentTracks}
              likedCount={likedTracks.length}
              playback={playback}
              localDeviceId={engineRef.current?.getDeviceId() ?? null}
              demoMode={demoMode}
              onTransferHere={() => {
                const localId = engineRef.current?.getDeviceId();
                if (localId) void handleSelectDevice(localId);
              }}
              onOpenCollection={handleOpenCollection}
              onPlayTrack={(track, list) => void handlePlayTrack(track, list)}
            />
          ) : activeSection === 'library' ? (
            <LibraryScreen
              {...capabilities}
              playlists={playlists}
              albums={albums}
              likedCount={likedTracks.length}
              onOpenCollection={handleOpenCollection}
            />
          ) : activeSection === 'search' ? (
            <SearchScreen
              {...capabilities}
              onSearch={handleSearch}
              onPlayTrack={(track, list) => void handlePlayTrack(track, list)}
              onOpenCollection={handleOpenCollection}
            />
          ) : activeSection === 'now-playing' ? (
            <NowPlayingScreen
              {...capabilities}
              supportsDevices={adapterRef.current?.supportsDevices ?? (isAuthenticated || demoMode)}
              supportsSeek={adapterRef.current?.supportsSeek ?? activeProvider !== 'radio'}
              supportsAudioAnalysis={adapterRef.current?.supportsAudioAnalysis ?? false}
              audioLevel={audioLevel}
              playback={playback}
              displayPositionMs={displayPositionMs}
              devices={devices}
              queue={queue}
              isLiked={currentLiked}
              lyrics={lyrics}
              lyricsLoading={lyricsLoading}
              ambientMode={ambientMode}
              onEnterAmbient={enterAmbientMode}
              onExitAmbient={exitAmbientMode}
              onDrawerOpenChange={setNpDrawerOpen}
              onTogglePlay={() => void handleTogglePlay()}
              onPrevious={() => void handlePrevious()}
              onNext={() => void handleNext()}
              onSeekRelative={(delta) => void handleSeekRelative(delta)}
              onToggleShuffle={() => void handleToggleShuffle()}
              onCycleRepeat={() => void handleCycleRepeat()}
              onToggleLike={() => void handleToggleLike()}
              onSelectDevice={(id) => void handleSelectDevice(id)}
              onRefreshConnect={() => void refreshConnectInfo()}
              onPlayTrack={(track, list) => void handlePlayTrack(track, list)}
            />
          ) : (
            <SettingsScreen
              {...capabilities}
              user={user}
              deviceName={deviceName}
              diagnostics={diagnostics}
              demoMode={demoMode}
              onSaveDeviceName={(name) => {
                const cleaned = name.trim() || deviceName;
                setDeviceName(cleaned);
                saveDeviceName(cleaned);
                if (engineRef.current) void engineRef.current.renameDevice(cleaned);
                showToast(`Speaker name updated to ${cleaned}`, 'ok');
              }}
              onActivateAudio={() => {
                audioActivatedRef.current = false;
                ensureAudioActivated();
              }}
              onRefreshDiagnostics={() => {
                if (engineRef.current) void engineRef.current.runProbeOnly();
                else setDiagnostics(collectStaticDiagnostics());
              }}
              onSignOut={() => {
                if (activeProvider === 'radio') setActiveSection('sources');
                else if (activeProvider) disconnect(activeProvider);
                else switchToProvider('none');
              }}
            />
          )}
        </div>

        {showMiniBar && playback && (
          <MiniPlayerBar
            playback={playback}
            displayPositionMs={displayPositionMs}
            onOpenNowPlaying={() => {
              setSelectedCollection(null);
              setActiveSection('now-playing');
              void refreshConnectInfo();
            }}
            onTogglePlay={() => void handleTogglePlay()}
            onPrevious={() => void handlePrevious()}
            onNext={() => void handleNext()}
          />
        )}
      </main>

      {toast && <div className={`toast-bar ${toast.tone}`}>{toast.message}</div>}
    </div>
  );
}
export default App;
