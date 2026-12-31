import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { SourcesScreen, type SourceRequest } from './screens/SourcesScreen';
import { RadioProvider } from './providers/radioProvider';
import { JellyfinProvider } from './providers/jellyfinProvider';
import { SubsonicProvider } from './providers/subsonicProvider';
import { AppleMusicProvider } from './providers/appleMusicProvider';
import { PlexProvider } from './providers/plexProvider';
import { AudiobookshelfProvider } from './providers/audiobookshelfProvider';
import { PodcastsProvider } from './providers/podcastsProvider';
import {
  clearProviderConfig,
  loadProviderConfig,
  loadUiPrefs,
  registerRssBridgeResult,
  saveProviderConfig,
  saveActiveProvider,
  saveUiPrefs,
} from './providers/storage';
import {
  AMBIENT_THEMES,
  ENABLED_PROVIDERS,
  IS_APPSTORE_EDITION,
  type MusicProviderAdapter,
  type MusicProviderId,
  type ProviderCallbacks,
  type ProviderTrack,
  type ProvidersBridgeState,
  type SleepTimerMode,
  type UiPrefs,
} from './providers/types';
import {
  CompanionPublisher,
  parseCompanionCommand,
  publicText,
  type CompanionCommand,
} from './components/companion';
import {
  APPLE,
  SOURCE_NAMES,
  SPOTIFY,
  enabledProvider,
  isOpenSource,
  isSpotify,
} from './components/edition';
import { labelsFor } from './components/labels';
import { nearestTo } from './components/focus';
import { MiniPlayerBar } from './components/MiniPlayerBar';
import { SidebarRail } from './components/SidebarRail';
import { useCompanion } from './components/useCompanion';
import { canSleepAtTrackEnd, useSleepTimer } from './components/useSleepTimer';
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
import { HomeScreen, type HomeStatus } from './screens/HomeScreen';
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
  getHostPlatform,
  getPairingInfo,
  isValidAuthPayload,
  loadAuthSession,
  loadDeviceName,
  loadPendingPkce,
  postBridgeMessage,
  saveAuthSession,
  saveDeviceName,
  savePendingPkce,
  sendCompanionState,
} from './spotify/auth';
import { SpotifyPlayerEngine, collectStaticDiagnostics } from './spotify/playerEngine';
import { clearLyricsCache, fetchTrackLyrics, type TrackLyrics } from './spotify/lyrics';
import type {
  AuthSession,
  CollectionRef,
  CompanionState,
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

type ProviderConfig = NonNullable<ProvidersBridgeState[keyof ProvidersBridgeState]>;

const isConfigured = (id: MusicProviderId, session: AuthSession | null) =>
  isOpenSource(id) || (isSpotify(id) ? Boolean(session) : Boolean(loadProviderConfig(id)));

function initialSource(session: AuthSession | null): Source {
  let saved: unknown = window.__VEGA_BRIDGE__?.activeProvider;
  if (saved == null && !window.ReactNativeWebView?.postMessage) {
    try {
      saved = JSON.parse(localStorage.getItem('vegapulse_provider_active_v1') ?? 'null');
    } catch {
      return 'none';
    }
  }
  const id = saved == null ? SPOTIFY : enabledProvider(saved);
  return id && isConfigured(id, session) ? id : 'none';
}

function createAdapter(id: AdapterId, callbacks: ProviderCallbacks): MusicProviderAdapter {
  if (id === 'radio') return new RadioProvider(callbacks);
  if (id === 'podcasts') return new PodcastsProvider(callbacks);
  if (id === 'jellyfin') {
    const config = loadProviderConfig(id);
    if (config) return new JellyfinProvider(config, callbacks);
  } else if (id === 'subsonic') {
    const config = loadProviderConfig(id);
    if (config) return new SubsonicProvider(config, callbacks);
  } else if (id === 'plex') {
    const config = loadProviderConfig(id);
    if (config) return new PlexProvider(config, callbacks);
  } else if (id === 'audiobookshelf') {
    const config = loadProviderConfig(id);
    if (config) return new AudiobookshelfProvider(config, callbacks);
  } else if (!IS_APPSTORE_EDITION && id === APPLE) {
    const config = loadProviderConfig('apple');
    if (config) return new AppleMusicProvider(config, callbacks);
  }
  throw new Error('Reconnect this source to start listening.');
}

function applyPrefs(adapter: MusicProviderAdapter, change: Partial<UiPrefs>) {
  const { eqPreset, crossfadeSeconds, replayGainEnabled, playbackRate } = change;
  if (eqPreset !== undefined) adapter.setEqPreset?.(eqPreset);
  if (crossfadeSeconds !== undefined) adapter.setCrossfadeSeconds?.(crossfadeSeconds);
  if (replayGainEnabled !== undefined) adapter.setReplayGainEnabled?.(replayGainEnabled);
  if (playbackRate !== undefined) adapter.setPlaybackRate?.(playbackRate);
}

/** The account behind this error has already signed out, so there is nothing to report. */
const isSignedOut = (error: unknown) =>
  !IS_APPSTORE_EDITION && error instanceof SpotifySessionInvalidatedError;
const readDiagnostics = (): PlayerDiagnostics | null =>
  IS_APPSTORE_EDITION ? null : collectStaticDiagnostics();
const messageOf = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback;

/** Aims just past the start of a chapter, so rounding never lands in the one before it. */
const CHAPTER_LEAD_MS = 150;

export function App() {
  const [session, setSession] = useState<AuthSession | null>(() =>
    IS_APPSTORE_EDITION ? null : loadAuthSession(),
  );
  const [accountEpoch, setAccountEpoch] = useState(0);
  const [activeSource, setActiveSource] = useState<Source>(() => initialSource(session));
  const demoMode = activeSource === 'demo';
  const activeProvider = activeSource === 'none' || activeSource === 'demo' ? null : activeSource;
  const providerLabel = activeProvider ? SOURCE_NAMES[activeProvider] : demoMode ? 'Preview' : '';
  const adapterRef = useRef<MusicProviderAdapter | null>(null);
  const [adapter, setAdapter] = useState<MusicProviderAdapter | null>(null);
  /** Work for a source that has to be created first. */
  const pendingTaskRef = useRef<{
    id: AdapterId;
    run: (adapter: MusicProviderAdapter) => void;
  } | null>(null);
  const [prefs, setPrefs] = useState(loadUiPrefs);
  const prefsRef = useRef(prefs);
  const [volume, setVolume] = useState(1);
  const volumeRef = useRef(1);
  const [homeStatus, setHomeStatus] = useState<HomeStatus>('loading');
  const [sourceRequest, setSourceRequest] = useState<SourceRequest | null>(null);
  const [ambientActivity, setAmbientActivity] = useState(0);
  const companion = useCompanion();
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
  const [diagnostics, setDiagnostics] = useState(readDiagnostics);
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
  const currentTrack: ProviderTrack | null = playback?.track ?? null;
  const currentTrackRef = useRef(currentTrack);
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
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastFocusRectRef = useRef<DOMRect | null>(null);
  /** Set while a chosen track is loading, so Now Playing opens as soon as the track is known. */
  const openPlayerRef = useRef<{ previousTrackId?: string } | null>(null);
  const startCountRef = useRef(0);
  /** Counts requests to play something. Work for an older request must not touch the player. */
  const playSeqRef = useRef(0);
  const [starting, setStarting] = useState(false);

  const isAuthenticated = isSpotify(activeProvider) && Boolean(session);
  const playbackRef = useRef(playback);
  playbackRef.current = playback;
  const togglePlayRef = useRef<() => Promise<void>>(async () => undefined);
  const {
    sleep,
    sleepEnded,
    setSleepTimer,
    onAdapterSleepChange,
    reapplySleepTimer,
    wake: wakeFromSleep,
  } = useSleepTimer(adapterRef, () => {
    if (playbackRef.current?.isPlaying) void togglePlayRef.current();
  });
  const screenBlack = sleepEnded && prefs.oledDimOnSleep;
  const screenBlackRef = useRef(false);
  screenBlackRef.current = screenBlack;

  const resetAccountState = useCallback(() => {
    setToast(null);
    setAuthBusy(false);
    setAuthError(null);
    setDiagnostics(readDiagnostics());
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
    setHomeStatus('loading');
    clearLyricsCache();
  }, []);

  const showToast = useCallback((message: string, tone: 'info' | 'ok' | 'error' = 'info') => {
    setToast({ message, tone });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3500);
  }, []);

  const updatePrefs = useCallback((change: Partial<UiPrefs>) => {
    const next = { ...prefsRef.current, ...change };
    prefsRef.current = next;
    setPrefs(next);
    saveUiPrefs(next);
    if (adapterRef.current) applyPrefs(adapterRef.current, change);
  }, []);

  const cycleTheme = useCallback(
    (step: 1 | -1) => {
      const count = AMBIENT_THEMES.length;
      const index = AMBIENT_THEMES.indexOf(prefsRef.current.ambientTheme);
      updatePrefs({ ambientTheme: AMBIENT_THEMES[(index + step + count) % count] });
      setAmbientActivity((n) => n + 1);
    },
    [updatePrefs],
  );

  /** Drops every pending request to play, so that a late answer cannot open the player. */
  const cancelStarts = useCallback(() => {
    playSeqRef.current += 1;
    startCountRef.current += 1;
    openPlayerRef.current = null;
    setStarting(false);
  }, []);

  const switchToProvider = useCallback(
    (id: Source, auth?: AuthSession) => {
      if (id !== 'none' && id !== 'demo' && !ENABLED_PROVIDERS.includes(id)) return;
      sessionGenRef.current += 1;
      cancelStarts();
      pendingTaskRef.current = null;
      adapterRef.current?.destroy();
      adapterRef.current = null;
      setAdapter(null);
      if (id === 'none' || id === 'demo' || isSpotify(id)) reapplySleepTimer(null);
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
      setSourceRequest(null);
    },
    [cancelStarts, reapplySleepTimer, resetAccountState],
  );

  const openPlayer = useCallback(() => {
    openPlayerRef.current = null;
    setActiveSection('now-playing');
    setSelectedCollection(null);
    setSourceRequest(null);
  }, []);
  /** Tells the player that audio was asked for and has not arrived yet. */
  const whileStarting = useCallback(async (work: Promise<void>) => {
    const count = ++startCountRef.current;
    setStarting(true);
    try {
      await work;
    } finally {
      if (count === startCountRef.current) setStarting(false);
    }
  }, []);
  const playAndOpen = useCallback(
    async (
      target: MusicProviderAdapter,
      track: ProviderTrack,
      list?: ProviderTrack[],
      contextUri?: string,
    ) => {
      const seq = ++playSeqRef.current;
      const waiting = { previousTrackId: playbackRef.current?.track?.id };
      openPlayerRef.current = waiting;
      try {
        await whileStarting(target.playTrack(track, list, contextUri));
        if (seq === playSeqRef.current && openPlayerRef.current === waiting) openPlayer();
      } finally {
        if (openPlayerRef.current === waiting) openPlayerRef.current = null;
      }
    },
    [openPlayer, whileStarting],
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
        setHomeStatus('ready');
      } catch (err) {
        if (adapterRef.current !== adapter) return;
        setHomeStatus('error');
        showToast(messageOf(err, 'Unable to load library'), 'error');
      }
    },
    [showToast],
  );

  useEffect(() => {
    if (!activeProvider || isSpotify(activeProvider)) return;
    const gen = ++sessionGenRef.current;
    const isCurrent = () => gen === sessionGenRef.current;
    let created: MusicProviderAdapter;
    try {
      created = createAdapter(activeProvider, {
        onPlayback: (state) => {
          if (!isCurrent()) return;
          setPlayback(state);
          const waiting = openPlayerRef.current;
          if (waiting && state?.track && state.track.id !== waiting.previousTrackId) openPlayer();
        },
        onQueue: (tracks) => {
          if (isCurrent()) setQueue(tracks);
        },
        onSleepTimerChange: (remainingSec, mode) => {
          if (isCurrent()) onAdapterSleepChange(remainingSec, mode);
        },
        onError: (message) => {
          if (isCurrent()) showToast(message, 'error');
        },
      });
    } catch (err) {
      setHomeStatus('error');
      showToast(messageOf(err, 'Unable to connect'), 'error');
      return;
    }
    adapterRef.current = created;
    applyPrefs(created, prefsRef.current);
    created.setVolume?.(volumeRef.current);
    reapplySleepTimer(created);
    setAdapter(created);
    void loadProviderHome(created);
    const task = pendingTaskRef.current;
    pendingTaskRef.current = null;
    if (task?.id === activeProvider) task.run(created);
    return () => {
      if (adapterRef.current !== created) return;
      sessionGenRef.current += 1;
      cancelStarts();
      adapterRef.current = null;
      setAdapter(null);
      created.destroy();
    };
  }, [
    activeProvider,
    accountEpoch,
    cancelStarts,
    loadProviderHome,
    onAdapterSleepChange,
    openPlayer,
    reapplySleepTimer,
    showToast,
  ]);

  const themeUsesAudio = prefs.ambientTheme === 'classic' || prefs.ambientTheme === 'hifi';
  const analysing = ambientMode && themeUsesAudio;
  useEffect(() => adapter?.setAnalyserActive(analysing), [adapter, analysing]);
  const audioSampler = useMemo(
    () =>
      adapter?.supportsAudioAnalysis
        ? {
            getAudioLevel: () => adapter.getAudioLevel(),
            getAudioSpectrum: (bands: number) => adapter.getAudioSpectrum?.(bands) ?? [],
          }
        : null,
    [adapter],
  );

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
        setHomeStatus('ready');
      } catch (err) {
        if (isSignedOut(err) || gen !== sessionGenRef.current) return;
        setHomeStatus('error');
        showToast(messageOf(err, 'Unable to load your library'), 'error');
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
      const provider = enabledProvider(payload?.provider);
      if (!provider) return;
      if (isSpotify(provider)) {
        if (!isValidAuthPayload(payload.auth)) return;
        switchToProvider(provider, payload.auth);
      } else {
        try {
          saveProviderConfig(provider, payload.auth as ProviderConfig);
        } catch {
          return;
        }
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

    if (!IS_APPSTORE_EDITION) {
      window.__onSpotifyOAuthCallback = (payload) => void completeOAuthCode(payload);
      window.__onVegaAuthUpdated = (nextAuth) => {
        if (!isValidAuthPayload(nextAuth)) return;
        switchToProvider('spotify', nextAuth);
        setPairing((prev) => ({ ...prev, pin: null, expiresAtMs: null }));
        showToast('Spotify paired from companion device', 'ok');
      };
    }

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
      if (!IS_APPSTORE_EDITION) {
        delete window.__onSpotifyOAuthCallback;
        delete window.__onVegaAuthUpdated;
      }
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
    setHomeStatus('ready');
  }, [switchToProvider]);

  /** Where playback is right now. Providers report less often than the screen needs. */
  const playbackRate = adapter?.setPlaybackRate ? prefs.playbackRate : 1;
  const positionNow = useCallback(() => {
    const state = playbackRef.current;
    if (!state || state.track?.audioQuality?.isLive) return 0;
    if (!state.isPlaying) return state.progressMs;
    const position = state.progressMs + (Date.now() - state.updatedAt) * playbackRate;
    const duration = state.durationMs || state.track?.duration_ms || 0;
    return duration > 0 ? Math.min(duration, position) : position;
  }, [playbackRate]);

  useEffect(() => {
    const updatePosition = () => setDisplayPositionMs(positionNow());
    updatePosition();
    if (!playback?.isPlaying) return;
    const timer = window.setInterval(updatePosition, 250);
    return () => window.clearInterval(timer);
  }, [playback, positionNow]);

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
  const liveTrackKey = currentTrack?.liveTrackKey ?? '';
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
    const live = Boolean(track.audioQuality?.isLive);
    if (track.mediaType === 'episode' || (live && !liveTrackKey)) {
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
      if (native || live || controller.signal.aborted) return native ?? null;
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
  }, [activeSection, adapter, currentTrackKey, demoMode, liveTrackKey]);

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
    if (canAutoAmbient) scheduleAmbientIdleTimer();
    return clearAmbientIdleTimer;
  }, [canAutoAmbient, clearAmbientIdleTimer, scheduleAmbientIdleTimer]);

  // A moving pointer brings the theme bar back. A tap outside the bar leaves Ambient Mode.
  useEffect(() => {
    const onPointerDown = () => {
      if (!ambientModeRef.current) scheduleAmbientIdleTimer();
    };
    const onPointerMove = (e: MouseEvent) => {
      const prev = lastPointerRef.current;
      if (prev && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 8) return;
      lastPointerRef.current = { x: e.clientX, y: e.clientY };
      if (ambientModeRef.current) setAmbientActivity((n) => n + 1);
      else scheduleAmbientIdleTimer();
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('mousemove', onPointerMove);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('mousemove', onPointerMove);
    };
  }, [scheduleAmbientIdleTimer]);

  const isPlaying = Boolean(playback?.isPlaying);
  useEffect(() => {
    if (isPlaying) wakeFromSleep();
  }, [isPlaying, wakeFromSleep]);

  // Sync liked status for current track using Feb 2026 /me/library/contains
  useEffect(() => {
    const track = playback?.track;
    if (track && (demoMode || adapterRef.current)) {
      setCurrentLiked(likedTracks.some((t) => t.id === track.id));
      return;
    }
    if (!track || track.mediaType === 'episode') {
      setCurrentLiked(false);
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

  useLayoutEffect(() => {
    lastFocusRectRef.current = null;
    openPlayerRef.current = null;
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [activeSection, selectedCollection]);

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
            uri: collection.uri ?? '',
            images: collection.imageUrl ? [{ url: collection.imageUrl }] : [],
          };
          tracks = await api.getAlbumTracks(album, 50);
        }
        if (current()) setCollectionTracks(tracks);
      } catch (err) {
        if (!isSignedOut(err) && current()) {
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
  const runStart = useCallback(
    (command: (adapter: MusicProviderAdapter) => Promise<void>) => {
      playSeqRef.current += 1;
      return runCommand((adapter) => whileStarting(command(adapter)));
    },
    [runCommand, whileStarting],
  );

  const handleTogglePlay = useCallback(async () => {
    if (adapterRef.current) return runStart((adapter) => adapter.togglePlay());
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
    playSeqRef.current += 1;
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
      if (gen === sessionGenRef.current && !isSignedOut(err)) {
        showToast(err instanceof Error ? err.message : 'Playback command failed', 'error');
      }
    }
  }, [runStart, demoMode, displayPositionMs, ensureAudioActivated, playback, showToast]);

  const handlePlayTrack = useCallback(
    async (track: SpotifyTrack, list?: SpotifyTrack[], contextUri?: string) => {
      ensureAudioActivated();
      if (demoMode) {
        playSeqRef.current += 1;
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
        return runCommand((adapter) => playAndOpen(adapter, track, list, contextUri));
      }
      const api = apiRef.current;
      if (!api) return;
      const seq = ++playSeqRef.current;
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
        if (seq !== playSeqRef.current) return;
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
        if (seq === playSeqRef.current && !isSignedOut(err)) {
          showToast(err instanceof Error ? err.message : 'Unable to start track', 'error');
        }
      }
    },
    [runCommand, playAndOpen, demoMode, deviceName, ensureAudioActivated, playback, showToast],
  );

  const handleNext = useCallback(async () => {
    if (adapterRef.current) return runStart((adapter) => adapter.next());
    ensureAudioActivated();
    if (demoMode) {
      const idx = DEMO_TRACKS.findIndex((t) => t.id === playback?.track?.id);
      const nextTrack = DEMO_TRACKS[(idx + 1) % DEMO_TRACKS.length];
      await handlePlayTrack(nextTrack, DEMO_TRACKS);
      return;
    }
    const gen = sessionGenRef.current;
    playSeqRef.current += 1;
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
      if (gen === sessionGenRef.current && !isSignedOut(err)) {
        showToast(err instanceof Error ? err.message : 'Skip failed', 'error');
      }
    }
  }, [runStart, demoMode, ensureAudioActivated, handlePlayTrack, playback, showToast]);

  const handlePrevious = useCallback(async () => {
    if (adapterRef.current) return runStart((adapter) => adapter.previous());
    ensureAudioActivated();
    if (demoMode) {
      const idx = DEMO_TRACKS.findIndex((t) => t.id === playback?.track?.id);
      const prevTrack = DEMO_TRACKS[(idx - 1 + DEMO_TRACKS.length) % DEMO_TRACKS.length];
      await handlePlayTrack(prevTrack, DEMO_TRACKS);
      return;
    }
    const gen = sessionGenRef.current;
    playSeqRef.current += 1;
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
      if (gen === sessionGenRef.current && !isSignedOut(err)) {
        showToast(err instanceof Error ? err.message : 'Previous failed', 'error');
      }
    }
  }, [runStart, demoMode, ensureAudioActivated, handlePlayTrack, playback, showToast]);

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
      if (gen === sessionGenRef.current && !isSignedOut(err)) {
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
      if (gen === sessionGenRef.current && !isSignedOut(err)) {
        showToast(err instanceof Error ? err.message : 'Repeat failed', 'error');
      }
    }
  }, [runCommand, demoMode, playback, showToast]);

  const handleToggleLike = useCallback(async () => {
    const track = playback?.track;
    if (!track || (track.mediaType === 'episode' && !adapterRef.current)) return;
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
      if (!isSignedOut(err)) {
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
        if (gen === sessionGenRef.current && !isSignedOut(err)) {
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

  togglePlayRef.current = handleTogglePlay;

  const openSection = useCallback(
    (section: NavSection) => {
      setSelectedCollection(null);
      setSourceRequest(null);
      setActiveSection(section);
      const active = adapterRef.current;
      if (section === 'now-playing') void refreshConnectInfo();
      else if (section === 'home' && active && labelsFor(active.id).spoken)
        void loadProviderHome(active);
    },
    [loadProviderHome, refreshConnectInfo],
  );
  const openSources = useCallback((provider: MusicProviderId, serverUrl?: string) => {
    setSelectedCollection(null);
    setSourceRequest((prev) => ({ provider, serverUrl, nonce: (prev?.nonce ?? 0) + 1 }));
    setActiveSection('sources');
  }, []);

  const handleBackAction = useCallback(() => {
    if (screenBlackRef.current) {
      wakeFromSleep();
      return true;
    }
    if (ambientModeRef.current) {
      exitAmbientMode();
      return true;
    }
    if (selectedCollection) {
      setSelectedCollection(null);
      return true;
    }
    if (activeSection !== 'home') {
      openSection('home');
      return true;
    }
    return false;
  }, [activeSection, exitAmbientMode, openSection, selectedCollection, wakeFromSleep]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      ensureAudioActivated();
      const active = document.activeElement as HTMLElement | null;
      if (active && active !== document.body)
        lastFocusRectRef.current = active.getBoundingClientRect();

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
      if (screenBlackRef.current) {
        event.preventDefault();
        wakeFromSleep();
        return;
      }
      if (ambientModeRef.current) {
        event.preventDefault();
        if (event.key === 'ArrowLeft') cycleTheme(-1);
        else if (event.key === 'ArrowRight') cycleTheme(1);
        else if (event.key === 'ArrowUp' || event.key === 'ArrowDown')
          setAmbientActivity((n) => n + 1);
        else exitAmbientMode();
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
        const place = lastFocusRectRef.current;
        focusElement(place ? nearestTo(place, candidates) : pickInitialFocus(document));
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
      else if (key === 'back') return handleBackAction();
      else if (key === 'menu') setActiveSection('now-playing');
      else return false;
      return true;
    };

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      delete window.__onVegaMediaKey;
    };
  }, [
    cycleTheme,
    ensureAudioActivated,
    exitAmbientMode,
    handleBackAction,
    handleNext,
    handlePrevious,
    handleTogglePlay,
    scheduleAmbientIdleTimer,
    wakeFromSleep,
  ]);

  const disconnect = (id: MusicProviderId) => {
    if (isSpotify(id)) {
      if (window.__VEGA_BRIDGE__) window.__VEGA_BRIDGE__.auth = null;
      sessionRef.current = null;
      clearAuthSession();
      clearPendingPkce();
      setSession(null);
      postBridgeMessage('ROTATE_PIN');
    } else {
      clearProviderConfig(id);
    }
    if (activeProvider !== id) {
      showToast(`${SOURCE_NAMES[id]} disconnected`, 'ok');
      return;
    }
    const next =
      ENABLED_PROVIDERS.find(
        (other) => !isOpenSource(other) && isConfigured(other, sessionRef.current),
      ) ?? 'radio';
    switchToProvider(next);
    if (activeSection === 'sources') setActiveSection('sources');
    showToast(`${SOURCE_NAMES[id]} disconnected. Switched to ${SOURCE_NAMES[next]}.`, 'ok');
  };

  const updateStations = (change: (radio: RadioProvider) => void) => {
    const active = adapterRef.current instanceof RadioProvider ? adapterRef.current : null;
    const radio = active ?? new RadioProvider({ onPlayback: () => undefined });
    try {
      change(radio);
      if (active) void loadProviderHome(active);
      showToast('Stations updated', 'ok');
    } finally {
      if (!active) radio.destroy();
    }
  };

  const withPodcasts = async <T,>(task: (podcasts: PodcastsProvider) => T | Promise<T>) => {
    const active = adapterRef.current instanceof PodcastsProvider ? adapterRef.current : null;
    const podcasts = active ?? new PodcastsProvider({ onPlayback: () => undefined });
    try {
      const result = await task(podcasts);
      if (active && adapterRef.current === active) void loadProviderHome(active);
      return result;
    } finally {
      if (!active) podcasts.destroy();
    }
  };
  const showSubscription =
    adapter instanceof PodcastsProvider && selectedCollection?.kind === 'album';
  const subscribed = showSubscription ? adapter.isSubscribed(selectedCollection.id) : null;
  const toggleSubscription = () => {
    if (!selectedCollection) return;
    const { id, title } = selectedCollection;
    void withPodcasts((podcasts) => {
      if (subscribed) podcasts.unsubscribe(id);
      else podcasts.subscribe(id);
    }).then(
      () => showToast(subscribed ? `Unsubscribed from ${title}` : `Subscribed to ${title}`, 'ok'),
      (err: unknown) => showToast(messageOf(err, 'Unable to update your podcasts'), 'error'),
    );
  };

  const changeVolume = (next: number) => {
    if (!adapterRef.current?.setVolume) {
      showToast('This source does not allow volume changes from the remote.');
      return;
    }
    volumeRef.current = next;
    setVolume(next);
    adapterRef.current.setVolume(next);
  };
  const seekTo = (positionMs: number) => {
    if (!playback?.track || playback.track.audioQuality?.isLive) return;
    void handleSeekRelative(positionMs - positionNow());
  };
  const chooseSleepTimer = (mode: SleepTimerMode) => {
    if (mode === 'end_of_track' && !canSleepAtTrackEnd(adapterRef.current))
      showToast('This source cannot stop at the end of a track. Pick a time instead.');
    else setSleepTimer(mode);
  };

  /** Runs on the named source, switching to it first when another one is active. */
  const withProvider = (id: AdapterId, task: (adapter: MusicProviderAdapter) => Promise<void>) => {
    const run = () => void runCommand(task);
    if (adapterRef.current?.id === id) {
      run();
      return;
    }
    switchToProvider(id);
    pendingTaskRef.current = { id, run };
  };
  /** Plays what `find` returns, unless something else was chosen while it was looking. */
  const playFound = async (
    active: MusicProviderAdapter,
    find: () => Promise<ProviderTrack[]>,
  ) => {
    const seq = ++playSeqRef.current;
    const tracks = await find();
    if (seq === playSeqRef.current && tracks.length) await playAndOpen(active, tracks[0], tracks);
    if (adapterRef.current === active) void loadProviderHome(active);
  };

  const runCompanionCommand = (command: CompanionCommand) => {
    switch (command.type) {
      case 'toggle_play':
        return void handleTogglePlay();
      case 'next':
        return void handleNext();
      case 'prev':
        return void handlePrevious();
      case 'seek':
        return seekTo(command.positionMs);
      case 'volume':
        return changeVolume(command.volume);
      case 'ambient_theme':
        return updatePrefs({ ambientTheme: command.theme });
      case 'eq_preset':
        return updatePrefs({ eqPreset: command.preset });
      case 'sleep_timer':
        return chooseSleepTimer(command.mode);
      case 'setup_server_url':
        return openSources(command.provider, command.serverUrl);
      case 'switch_provider': {
        const { provider } = command;
        if (provider === activeProvider) return;
        if (isConfigured(provider, sessionRef.current)) return switchToProvider(provider);
        openSources(provider);
        return showToast(`Set up ${SOURCE_NAMES[provider]} to switch to it.`);
      }
      case 'play_radio_url':
        return withProvider('radio', async (active) => {
          if (!(active instanceof RadioProvider)) return;
          await playFound(active, async () => {
            const list = { kind: 'playlist', id: 'stations', title: '' } as const;
            const saved = await active.loadCollectionTracks(list);
            const known = saved.find((station) => station.streamUrl === command.url.trim());
            const id = known?.id ?? active.addCustomStation(command.name, command.url).id;
            const stations = await active.loadCollectionTracks(list);
            return stations.filter((station) => station.id === id);
          });
        });
      case 'play_podcast_rss':
        return withProvider('podcasts', async (active) => {
          if (!(active instanceof PodcastsProvider)) return;
          await playFound(active, async () => {
            const { id, title } = await active.addFeedUrl(command.url);
            return active.loadCollectionTracks({ kind: 'album', id, title });
          });
        });
    }
  };

  const onHostEvent = (event: unknown) => {
    if (!event || typeof event !== 'object') return;
    const { type, payload } = event as { type?: unknown; payload?: unknown };
    if (type === 'FETCH_PUBLIC_RSS_RESULT') registerRssBridgeResult(event);
    else if (type === 'COMPANION_STATUS') companion.receiveStatus(payload);
    else if (type === 'COMPANION_COMMAND') {
      const command = parseCompanionCommand(payload);
      if (command) runCompanionCommand(command);
    } else if (type === 'UI_PREFS_UPDATED') {
      window.__VEGA_BRIDGE__ = { ...window.__VEGA_BRIDGE__, uiPrefs: payload as UiPrefs };
      const next = loadUiPrefs();
      prefsRef.current = next;
      setPrefs(next);
      if (adapterRef.current) applyPrefs(adapterRef.current, next);
    }
  };
  const hostEventRef = useRef(onHostEvent);
  hostEventRef.current = onHostEvent;
  useEffect(() => {
    window.__onVegaHostEvent = (event) => hostEventRef.current(event);
    return () => {
      delete window.__onVegaHostEvent;
    };
  }, []);

  const live = Boolean(currentTrack?.audioQuality?.isLive);
  const supportsSound = Boolean(adapter?.setEqPreset);
  const companionState: CompanionState = {
    title: publicText(currentTrack?.name),
    artist: publicText(currentTrack?.artists.map(({ name }) => name).join(', ')),
    album: publicText(currentTrack?.album.name),
    ...(activeProvider ? { provider: activeProvider, providerName: providerLabel } : {}),
    isPlaying,
    isLive: live,
    canSeek: Boolean(currentTrack) && !live && (adapter?.supportsSeek ?? true),
    positionMs: Math.floor(displayPositionMs / 1000) * 1000,
    durationMs: live ? 0 : playback?.durationMs || currentTrack?.duration_ms || 0,
    ...(adapter?.setVolume ? { volume } : {}),
    playbackRate: live ? 1 : playbackRate,
    ambientTheme: prefs.ambientTheme,
    eqPreset: prefs.eqPreset,
    sleepTimer: sleep.mode,
    ...(sleep.remainingSec === null ? {} : { sleepRemainingMs: sleep.remainingSec * 1000 }),
  };
  const companionStateRef = useRef(companionState);
  companionStateRef.current = companionState;
  const [publisher] = useState(() => new CompanionPublisher(sendCompanionState));
  /** Fire OS also fills the system media controls from this, so it needs the state at all times. */
  const publishing = companion.status.active || getHostPlatform() === 'fireos';
  const companionStateKey = publishing ? JSON.stringify(companionState) : '';
  useEffect(() => {
    if (companionStateKey) publisher.publish(companionStateRef.current);
    else publisher.stop();
  }, [companionStateKey, publisher]);
  useEffect(() => () => publisher.stop(), [publisher]);

  const setup = { pairing, onStartTvOAuth: handleStartTvOAuth, busy: authBusy, error: authError };
  const supportsFavorites = adapter?.supportsFavorites ?? (demoMode || isSpotify(activeProvider));
  const toastBar = toast && (
    <div className={`toast-bar ${toast.tone}`} role="status">
      {toast.message}
    </div>
  );

  if (activeSource === 'none' && activeSection !== 'sources') {
    return (
      <>
        <OnboardingScreen
          {...setup}
          onRadio={() => switchToProvider('radio')}
          onPodcasts={() => switchToProvider('podcasts')}
          onSources={() => setActiveSection('sources')}
          onEnterDemo={enterDemoMode}
        />
        {toastBar}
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
        watchesSpeaker={isAuthenticated}
        onSelect={openSection}
      />

      <main className="main-viewport" ref={mainRef}>
        <div ref={scrollRef} className={`screen-scroll ${showMiniBar ? 'has-mini-bar' : ''}`}>
          {selectedCollection ? (
            <CollectionDetailScreen
              activeProvider={activeProvider}
              collection={selectedCollection}
              tracks={collectionTracks}
              loading={collectionLoading}
              currentTrackId={currentTrack?.id ?? null}
              subscribed={subscribed}
              onToggleSubscription={toggleSubscription}
              onBack={() => setSelectedCollection(null)}
              onPlayTrack={(track, list) =>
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
                  void runCommand((active) => active.toggleShuffle());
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
              accountLinked={Boolean(session)}
              companion={companion}
              request={sourceRequest}
              onBack={() => openSection('home')}
              onSwitch={switchToProvider}
              onDisconnect={disconnect}
              onConnect={(id, config) => {
                saveProviderConfig(id, config);
                switchToProvider(id);
              }}
              onAddStation={(name, url, genre) =>
                updateStations((radio) => radio.addCustomStation(name, url, genre))
              }
              onRemoveStation={(id) => updateStations((radio) => radio.removeCustomStation(id))}
              onPodcasts={withPodcasts}
              onFindPodcasts={() => {
                if (activeProvider !== 'podcasts') switchToProvider('podcasts');
                setActiveSection('search');
              }}
            />
          ) : activeSection === 'home' ? (
            <HomeScreen
              activeProvider={activeProvider}
              providerLabel={providerLabel}
              supportsFavorites={supportsFavorites}
              status={homeStatus}
              user={user}
              playlists={playlists}
              albums={albums}
              recentTracks={recentTracks}
              likedCount={likedTracks.length}
              playback={playback}
              localDeviceId={engineRef.current?.getDeviceId() ?? null}
              demoMode={demoMode}
              onRetry={() => {
                setHomeStatus('loading');
                if (adapterRef.current) void loadProviderHome(adapterRef.current);
                else if (apiRef.current) void loadLibraryData(apiRef.current, sessionGenRef.current);
              }}
              onManageSource={() => activeProvider && openSources(activeProvider)}
              onTransferHere={() => {
                const localId = engineRef.current?.getDeviceId();
                if (localId) void handleSelectDevice(localId);
              }}
              onOpenCollection={handleOpenCollection}
              onPlayTrack={(track, list) => void handlePlayTrack(track, list)}
            />
          ) : activeSection === 'library' ? (
            <LibraryScreen
              activeProvider={activeProvider}
              supportsFavorites={supportsFavorites}
              playlists={playlists}
              albums={albums}
              likedCount={likedTracks.length}
              onOpenCollection={handleOpenCollection}
            />
          ) : activeSection === 'search' ? (
            <SearchScreen
              activeProvider={activeProvider}
              providerLabel={providerLabel}
              onSearch={handleSearch}
              onPlayTrack={(track, list) => void handlePlayTrack(track, list)}
              onOpenCollection={handleOpenCollection}
            />
          ) : activeSection === 'now-playing' ? (
            <NowPlayingScreen
              providerLabel={providerLabel}
              emptyHint={
                !IS_APPSTORE_EDITION && isAuthenticated
                  ? 'Pick a track from Home or select this TV in the Spotify mobile app.'
                  : undefined
              }
              supportsDevices={adapter?.supportsDevices ?? (isAuthenticated || demoMode)}
              supportsFavorites={supportsFavorites}
              supportsSeek={adapter?.supportsSeek ?? true}
              supportsSound={supportsSound}
              audio={audioSampler}
              prefs={prefs}
              sleep={sleep}
              ambientActivity={ambientActivity}
              playback={playback}
              starting={starting}
              displayPositionMs={displayPositionMs}
              devices={devices}
              queue={queue}
              isLiked={currentLiked}
              lyrics={lyrics}
              lyricsLoading={lyricsLoading}
              ambientMode={ambientMode}
              onPrefsChange={updatePrefs}
              onSleepTimer={chooseSleepTimer}
              onEnterAmbient={enterAmbientMode}
              onExitAmbient={exitAmbientMode}
              onDrawerOpenChange={setNpDrawerOpen}
              onTogglePlay={() => void handleTogglePlay()}
              onPrevious={() => void handlePrevious()}
              onNext={() => void handleNext()}
              onSeekRelative={(delta) => void handleSeekRelative(delta)}
              onSeekTo={(positionMs) => seekTo(positionMs + CHAPTER_LEAD_MS)}
              onToggleShuffle={() => void handleToggleShuffle()}
              onCycleRepeat={() => void handleCycleRepeat()}
              onToggleLike={() => void handleToggleLike()}
              onSelectDevice={(id) => void handleSelectDevice(id)}
              onRefreshConnect={() => void refreshConnectInfo()}
              onPlayTrack={(track, list) => void handlePlayTrack(track, list)}
            />
          ) : (
            <SettingsScreen
              activeProvider={activeProvider}
              providerLabel={providerLabel}
              supportsSound={supportsSound}
              user={user}
              deviceName={deviceName}
              diagnostics={diagnostics}
              demoMode={demoMode}
              prefs={prefs}
              sleep={sleep}
              companion={companion}
              onPrefsChange={updatePrefs}
              onSleepTimer={chooseSleepTimer}
              onManageSources={() => openSection('sources')}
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
                else setDiagnostics(readDiagnostics());
              }}
              onSignOut={() => {
                if (activeProvider) disconnect(activeProvider);
                else switchToProvider('none');
              }}
            />
          )}
        </div>

        {showMiniBar && playback && (
          <MiniPlayerBar
            playback={playback}
            starting={starting}
            displayPositionMs={displayPositionMs}
            sleep={sleep}
            onOpenNowPlaying={() => openSection('now-playing')}
            onTogglePlay={() => void handleTogglePlay()}
            onPrevious={() => void handlePrevious()}
            onNext={() => void handleNext()}
          />
        )}
      </main>

      {toastBar}
      {screenBlack && (
        <div
          className="sleep-blackout"
          role="dialog"
          aria-label="Screen off after the sleep timer. Press any key to turn it on."
          onClick={wakeFromSleep}
        />
      )}
    </div>
  );
}
export default App;
