import { useCallback, useEffect, useRef, useState } from 'react';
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
import {
  SpotifyApiClient,
  SpotifySessionInvalidatedError,
} from './spotify/api';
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
import {
  SpotifyPlayerEngine,
  collectStaticDiagnostics,
} from './spotify/playerEngine';
import {
  clearLyricsCache,
  fetchTrackLyrics,
  type TrackLyrics,
} from './spotify/lyrics';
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

export function App() {
  const [session, setSession] = useState<AuthSession | null>(() => loadAuthSession());
  const [accountEpoch, setAccountEpoch] = useState(0);
  const [demoMode, setDemoMode] = useState(false);
  const [activeSection, setActiveSection] = useState<NavSection>('home');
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

  const isAuthenticated = Boolean(session);

  const resetAccountState = useCallback(() => {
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
        apiRef.current?.invalidate();
        apiRef.current = null;
        sessionGenRef.current += 1;
        resetAccountState();
        sessionRef.current = nextSession;
        saveAuthSession(nextSession);
        setDemoMode(false);
        setSession(nextSession);
        setAccountEpoch((prev) => prev + 1);
        setActiveSection('home');
        showToast('Paired with Spotify', 'ok');
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to exchange Spotify token';
        setAuthError(msg);
      } finally {
        setAuthBusy(false);
      }
    },
    [resetAccountState, showToast],
  );

  useEffect(() => {
    postBridgeMessage('READY');

    const probeEngine = new SpotifyPlayerEngine(deviceNameRef.current, {
      getAccessToken: () => Promise.reject(new Error('Not signed in')),
      onDiagnostics: (nextDiag) => setDiagnostics(nextDiag),
      onLocalState: () => {},
    });
    void probeEngine.runProbeOnly();

    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const state = params.get('state');
    const error = params.get('error');
    if (code || error) {
      window.history.replaceState({}, document.title, window.location.pathname);
      void completeOAuthCode({
        code: code ?? undefined,
        state: state ?? undefined,
        error: error ?? undefined,
      });
    }

    window.__onSpotifyOAuthCallback = (payload) => {
      void completeOAuthCode(payload);
    };

    window.__onVegaAuthUpdated = (nextAuth) => {
      if (isValidAuthPayload(nextAuth)) {
        apiRef.current?.invalidate();
        apiRef.current = null;
        sessionGenRef.current += 1;
        resetAccountState();
        sessionRef.current = nextAuth;
        saveAuthSession(nextAuth);
        setDemoMode(false);
        setSession(nextAuth);
        setAccountEpoch((prev) => prev + 1);
        setActiveSection('home');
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
      probeEngine.destroy();
      delete window.__onSpotifyOAuthCallback;
      delete window.__onVegaAuthUpdated;
      delete window.__onVegaPairingUpdated;
      delete window.__onVegaHostError;
    };
  }, [completeOAuthCode, resetAccountState, showToast]);

  // Initialize Spotify API client & Web Playback SDK when authenticated or account epoch changes
  useEffect(() => {
    const activeSession = sessionRef.current;
    if (!isAuthenticated || !activeSession || demoMode) {
      apiRef.current?.invalidate();
      apiRef.current = null;
      if (engineRef.current) {
        engineRef.current.destroy();
        engineRef.current = null;
      }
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
            setPlayback((prev) =>
              localId && prev?.device?.id === localId && prev.isPlaying ? prev : null,
            );
          }
        })
        .catch(() => {});
    }, 5000);

    return () => {
      window.clearInterval(pollId);
      api.invalidate();
      engine.destroy();
      if (apiRef.current === api) apiRef.current = null;
      if (engineRef.current === engine) engineRef.current = null;
    };
  }, [accountEpoch, demoMode, isAuthenticated, loadLibraryData, showToast]);

  // Sync updated access token into existing API client without recreating player
  useEffect(() => {
    if (session && apiRef.current) {
      apiRef.current.updateSession(session);
    }
  }, [session]);

  const enterDemoMode = useCallback(() => {
    apiRef.current?.invalidate();
    sessionGenRef.current += 1;
    resetAccountState();
    setDemoMode(true);
    setUser(DEMO_USER);
    setPlaylists(DEMO_PLAYLISTS);
    setAlbums(DEMO_ALBUMS);
    setRecentTracks(DEMO_TRACKS);
    setLikedTracks(DEMO_TRACKS);
    setDevices(DEMO_DEVICES);
    setQueue(DEMO_TRACKS.slice(1));
    setPlayback({ ...DEMO_PLAYBACK, updatedAt: Date.now() });
    setActiveSection('home');
    setSelectedCollection(null);
  }, [resetAccountState]);

  // Smooth 250ms playback progress interpolation
  useEffect(() => {
    if (!playback) {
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
      const allFocusable = Array.from(
        root.querySelectorAll<HTMLElement>('[data-focusable="true"]'),
      ).filter((el) => !el.hasAttribute('disabled') && el.getAttribute('aria-disabled') !== 'true');
      let target: HTMLElement | null = null;
      if (hint) {
        if (hint.id) {
          target = allFocusable.find((el) => el.id === hint.id) ?? null;
        }
        if (!target && hint.ariaLabel) {
          target =
            allFocusable.find((el) => el.getAttribute('aria-label') === hint.ariaLabel) ?? null;
        }
        if (!target && hint.focusKey) {
          target =
            allFocusable.find((el) => el.getAttribute('data-focus-key') === hint.focusKey) ?? null;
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
    if (track.mediaType === 'episode') {
      setLyrics(null);
      setLyricsLoading(false);
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    setLyrics(null);
    setLyricsLoading(true);
    void fetchTrackLyrics(track, { signal: controller.signal }).then((result) => {
      if (!cancelled) {
        setLyrics(result);
        setLyricsLoading(false);
      }
    });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [activeSection, currentTrackKey, demoMode]);

  // Clear Ambient Mode if leaving Now Playing or losing active track
  useEffect(() => {
    if (!hasTrack || activeSection !== 'now-playing' || Boolean(selectedCollection) || !(session || demoMode)) {
      if (ambientModeRef.current) {
        exitAmbientMode();
      }
    }
  }, [activeSection, demoMode, exitAmbientMode, hasTrack, selectedCollection, session]);

  // Auto-enter Living-Room Ambient Mode after 25s of idle playback on Now Playing
  const canAutoAmbient =
    Boolean(session || demoMode) &&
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
    if (demoMode) {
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
  }, [activeSection, selectedCollection, isAuthenticated, demoMode]);

  const handleOpenCollection = useCallback(
    async (collection: CollectionRef) => {
      setSelectedCollection(collection);
      if (demoMode) {
        setCollectionTracks(DEMO_TRACKS);
        setCollectionLoading(false);
        return;
      }
      const api = apiRef.current;
      if (!api) return;
      const gen = sessionGenRef.current;
      setCollectionLoading(true);
      setCollectionTracks([]);
      try {
        let tracks: SpotifyTrack[] = [];
        if (collection.kind === 'liked') {
          tracks = await api.getSavedTracks(50);
          if (gen === sessionGenRef.current) setLikedTracks(tracks);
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
        if (gen === sessionGenRef.current) setCollectionTracks(tracks);
      } catch (err) {
        if (!(err instanceof SpotifySessionInvalidatedError) && gen === sessionGenRef.current) {
          showToast(err instanceof Error ? err.message : 'Unable to load tracks', 'error');
        }
      } finally {
        if (gen === sessionGenRef.current) setCollectionLoading(false);
      }
    },
    [albums, demoMode, showToast],
  );

  const handleTogglePlay = useCallback(async () => {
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
  }, [demoMode, displayPositionMs, ensureAudioActivated, playback, showToast]);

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
            : playback?.device ?? null,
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
    [demoMode, deviceName, ensureAudioActivated, playback, showToast],
  );

  const handleNext = useCallback(async () => {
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
  }, [demoMode, ensureAudioActivated, handlePlayTrack, playback, showToast]);

  const handlePrevious = useCallback(async () => {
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
  }, [demoMode, ensureAudioActivated, handlePlayTrack, playback, showToast]);

  const handleSeekRelative = useCallback(
    async (deltaMs: number) => {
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
    [demoMode, displayPositionMs, playback],
  );

  const handleToggleShuffle = useCallback(async () => {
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
  }, [demoMode, playback, showToast]);

  const handleCycleRepeat = useCallback(async () => {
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
  }, [demoMode, playback, showToast]);

  const handleToggleLike = useCallback(async () => {
    const track = playback?.track;
    if (!track || track.mediaType === 'episode') return;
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
  }, [currentLiked, demoMode, playback?.track, showToast]);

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
      if (!apiRef.current) {
        return { tracks: [], albums: [], artists: [], playlists: [] };
      }
      return apiRef.current.search(query, 10);
    },
    [demoMode],
  );

  const handleStartTvOAuth = useCallback(async (clientId: string) => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      const verifier = generateCodeVerifier();
      const challenge = await generateCodeChallenge(verifier);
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
    if (activeSection !== 'home' && (session || demoMode)) {
      setActiveSection('home');
      return true;
    }
    return false;
  }, [activeSection, demoMode, exitAmbientMode, selectedCollection, session]);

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
  }, [ensureAudioActivated, exitAmbientMode, handleBackAction, handleNext, handlePrevious, handleTogglePlay, scheduleAmbientIdleTimer]);

  const handleSignOut = () => {
    apiRef.current?.invalidate();
    apiRef.current = null;
    sessionGenRef.current += 1;
    sessionRef.current = null;
    clearAuthSession();
    clearPendingPkce();
    resetAccountState();
    setDemoMode(false);
    setSession(null);
    setAccountEpoch((prev) => prev + 1);
    setActiveSection('home');
    postBridgeMessage('ROTATE_PIN');
  };

  if (!session && !demoMode) {
    return (
      <>
        <OnboardingScreen
          diagnostics={diagnostics}
          pairing={pairing}
          onStartTvOAuth={handleStartTvOAuth}
          onEnterDemo={enterDemoMode}
          busy={authBusy}
          error={authError}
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
    <div className={`app-shell ${ambientMode ? 'ambient-active' : ''}`}>
      <div className="ambient-backdrop" style={{ background: ambientBg }} />
      <div className="ambient-vignette" />

      <SidebarRail
        activeSection={activeSection}
        diagnostics={diagnostics}
        demoMode={demoMode}
        onSelect={(section) => {
          setSelectedCollection(null);
          setActiveSection(section);
          if (section === 'now-playing') void refreshConnectInfo();
        }}
      />

      <main className="main-viewport" ref={mainRef}>
        <div className={`screen-scroll ${showMiniBar ? 'has-mini-bar' : ''}`}>
          {selectedCollection ? (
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
          ) : activeSection === 'home' ? (
            <HomeScreen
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
              playlists={playlists}
              albums={albums}
              likedCount={likedTracks.length}
              onOpenCollection={handleOpenCollection}
            />
          ) : activeSection === 'search' ? (
            <SearchScreen
              onSearch={handleSearch}
              onPlayTrack={(track, list) => void handlePlayTrack(track, list)}
              onOpenCollection={handleOpenCollection}
            />
          ) : activeSection === 'now-playing' ? (
            <NowPlayingScreen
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
              onSignOut={handleSignOut}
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
