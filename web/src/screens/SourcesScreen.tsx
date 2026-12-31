import { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { APPLE, SOURCE_NAMES, isOpenSource, isSpotify } from '../components/edition';
import { PhoneRemotePanel } from '../components/PhoneRemotePanel';
import type { CompanionControls } from '../components/useCompanion';
import { authorizeAppleMusic } from '../providers/appleMusicProvider';
import {
  authenticateByName,
  authenticateWithQuickConnect,
  initiateQuickConnect,
  pollQuickConnect,
} from '../providers/jellyfinProvider';
import { ping } from '../providers/subsonicProvider';
import { loadProviderConfig, normalizeServerUrl } from '../providers/storage';
import { ENABLED_PROVIDERS, IS_APPSTORE_EDITION, type MusicProviderId } from '../providers/types';
import { postBridgeMessage } from '../spotify/auth';
import { AccountPairing, type AccountPairingProps } from './OnboardingScreen';
import { AudiobookshelfSetup } from './sources/AudiobookshelfSetup';
import { PlexSetup } from './sources/PlexSetup';
import { PodcastSetup, type RunWithPodcasts } from './sources/PodcastSetup';
import {
  Field,
  getDeviceId,
  useSetupRequest,
  waitForPoll,
  type ConnectSource,
} from './sources/setup';

/** Opens one source, with a server address when the phone sent one. */
export interface SourceRequest {
  provider: MusicProviderId;
  serverUrl?: string;
  /** Changes with every request, so asking twice works. */
  nonce: number;
}

interface SourcesProps extends AccountPairingProps {
  activeProvider: MusicProviderId | null;
  accountLinked: boolean;
  companion: CompanionControls;
  request: SourceRequest | null;
  onSwitch: (id: MusicProviderId) => void;
  onDisconnect: (id: MusicProviderId) => void;
  onBack: () => void;
  onConnect: ConnectSource;
  onAddStation: (name: string, url: string, genre: string) => void;
  onRemoveStation: (id: string) => void;
  onPodcasts: RunWithPodcasts;
  onFindPodcasts: () => void;
}

interface SetupProps {
  id: MusicProviderId;
  props: SourcesProps;
  serverUrl?: string;
}

function RadioSetup({ props }: SetupProps) {
  const { error, run } = useSetupRequest();
  return (
    <form
      className="settings-card source-form"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        const field = (key: string) => String(data.get(key) ?? '');
        void run(() => {
          props.onAddStation(field('name'), field('streamUrl'), field('genre'));
          form.reset();
        });
      }}
    >
      <h2>Custom Stream URL</h2>
      <Field name="name" label="Station name" />
      <Field name="streamUrl" label="Stream URL" type="url" />
      <Field name="genre" label="Genre (optional)" optional />
      {error && <p role="alert">{error}</p>}
      <button type="submit" data-focusable="true" className="btn-primary">
        Add station
      </button>
      <div>
        {loadProviderConfig('radio')?.customStations.map((station) => (
          <div className="diag-row" key={station.id}>
            <span>{station.name}</span>
            <button
              type="button"
              data-focusable="true"
              className="btn-ghost"
              onClick={() => props.onRemoveStation(station.id)}
            >
              Remove
            </button>
          </div>
        ))}
      </div>
    </form>
  );
}

function MusicKitSetup({ props }: SetupProps) {
  const [developerToken, setDeveloperToken] = useState('');
  const { busy, error, cancel, run } = useSetupRequest();
  const { pairing, onConnect } = props;
  const connect = (form: HTMLFormElement, browser: boolean) =>
    void run(async (signal) => {
      const token = developerToken.trim();
      const musicUserToken = browser
        ? await authorizeAppleMusic(token)
        : String(new FormData(form).get('musicUserToken') ?? '').trim();
      if (!signal.aborted) onConnect('apple', { developerToken: token, musicUserToken });
    });
  return (
    <form
      className="settings-card source-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) connect(event.currentTarget, false);
      }}
    >
      <h2>Apple Music</h2>
      <p>
        Run <code>npm run pair:apple</code> on your Mac and enter the TV PIN, or enter both tokens below.
      </p>
      <strong className="source-code">
        {pairing.pin && /^\d{6}$/.test(pairing.pin) ? pairing.pin : '------'}
      </strong>
      {pairing.isNativeHost && (
        <button
          type="button"
          data-focusable="true"
          className="btn-ghost"
          onClick={() => postBridgeMessage('ROTATE_PIN')}
        >
          New PIN
        </button>
      )}
      <input
        className="text-input"
        data-focusable="true"
        type="password"
        autoComplete="off"
        required
        aria-label="Developer Token"
        placeholder="Developer Token"
        value={developerToken}
        disabled={busy}
        onChange={(e) => setDeveloperToken(e.target.value)}
      />
      <Field name="musicUserToken" label="Music User Token" type="password" disabled={busy} />
      {!pairing.isNativeHost && developerToken.trim() && (
        <button
          type="button"
          className="btn-secondary"
          data-focusable="true"
          disabled={busy}
          onClick={(e) => e.currentTarget.form && connect(e.currentTarget.form, true)}
        >
          Authorize in Browser
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      <button
        type={busy ? 'button' : 'submit'}
        data-focusable="true"
        className={busy ? 'btn-secondary' : 'btn-primary'}
        onClick={busy ? cancel : undefined}
      >
        {busy ? 'Cancel' : 'Connect'}
      </button>
    </form>
  );
}

function LibraryServerSetup({ id, props, serverUrl: prefilled }: SetupProps) {
  const [passwordMode, setPasswordMode] = useState(false);
  const [code, setCode] = useState('');
  const { busy, error, setError, cancel, run } = useSetupRequest();
  const quick = id === 'jellyfin' && !passwordMode;

  const quickConnect = async (serverUrl: string, signal: AbortSignal) => {
    const device = getDeviceId();
    const { Code, Secret } = await initiateQuickConnect(serverUrl, device);
    signal.throwIfAborted();
    if (!Secret || !/^[a-z0-9]{6}$/i.test(Code)) throw new Error('Quick Connect is unavailable.');
    setCode(Code);
    for (;;) {
      await waitForPoll(signal);
      const result = await pollQuickConnect(serverUrl, Secret, device);
      signal.throwIfAborted();
      if (result.Authenticated) return authenticateWithQuickConnect(serverUrl, Secret, device);
    }
  };
  const connect = (form: HTMLFormElement) =>
    void run(async (signal) => {
      const data = new FormData(form);
      const serverUrl = normalizeServerUrl(String(data.get('serverUrl') ?? ''));
      if (!serverUrl) throw new Error('Enter an HTTP or HTTPS server address.');
      const username = String(data.get('username') ?? '').trim();
      const password = String(data.get('password') ?? '');
      try {
        if (id === 'subsonic') {
          const config = { serverUrl, username, password };
          await ping(config);
          if (!signal.aborted) props.onConnect('subsonic', config);
          return;
        }
        const config = quick
          ? await quickConnect(serverUrl, signal)
          : await authenticateByName(serverUrl, username, password, getDeviceId());
        if (!signal.aborted) props.onConnect('jellyfin', config);
      } finally {
        if (!signal.aborted) setCode('');
      }
    });

  return (
    <form
      className="settings-card source-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) connect(event.currentTarget);
      }}
    >
      <h2>{SOURCE_NAMES[id]}</h2>
      <Field name="serverUrl" label="Server URL" type="url" defaultValue={prefilled} disabled={busy} />
      {quick ? (
        <p>Approve the code in Jellyfin under Settings / Quick Connect.</p>
      ) : (
        <>
          <Field name="username" label="Username" disabled={busy} />
          <Field name="password" label="Password" type="password" disabled={busy} />
          {id === 'subsonic' && <p>Your password is stored on this device for server requests.</p>}
        </>
      )}
      {code && (
        <strong className="source-code" role="status">
          {code}
        </strong>
      )}
      {error && <p role="alert">{error}</p>}
      {busy ? (
        <button
          type="button"
          data-focusable="true"
          className="btn-secondary"
          onClick={() => {
            cancel();
            setCode('');
          }}
        >
          Cancel
        </button>
      ) : (
        <button type="submit" data-focusable="true" className="btn-primary">
          {quick ? 'Start Quick Connect' : 'Connect'}
        </button>
      )}
      {id === 'jellyfin' && !busy && (
        <button
          type="button"
          data-focusable="true"
          className="btn-ghost"
          onClick={() => {
            setError('');
            setPasswordMode(!passwordMode);
          }}
        >
          {quick ? 'Use Username & Password' : 'Use Quick Connect'}
        </button>
      )}
    </form>
  );
}

function SourceSetup(setup: SetupProps) {
  const { id, props, serverUrl } = setup;
  if (!IS_APPSTORE_EDITION && isSpotify(id)) return <AccountPairing {...props} />;
  if (!IS_APPSTORE_EDITION && id === APPLE) return <MusicKitSetup {...setup} />;
  if (id === 'radio') return <RadioSetup {...setup} />;
  if (id === 'podcasts')
    return <PodcastSetup onPodcasts={props.onPodcasts} onFindPodcasts={props.onFindPodcasts} />;
  if (id === 'plex') return <PlexSetup serverUrl={serverUrl} onConnect={props.onConnect} />;
  if (id === 'audiobookshelf')
    return <AudiobookshelfSetup serverUrl={serverUrl} onConnect={props.onConnect} />;
  return <LibraryServerSetup {...setup} />;
}

export function SourcesScreen(props: SourcesProps) {
  const { activeProvider, request } = props;
  const panel = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<MusicProviderId>(
    request?.provider ?? activeProvider ?? 'jellyfin',
  );
  const [replacing, setReplacing] = useState(Boolean(request?.serverUrl));

  useEffect(() => {
    if (!request) return;
    setSelected(request.provider);
    setReplacing(Boolean(request.serverUrl));
  }, [request]);

  const connected = (id: MusicProviderId) =>
    isOpenSource(id) || (isSpotify(id) ? props.accountLinked : Boolean(loadProviderConfig(id)));
  const select = (id: MusicProviderId) => {
    setSelected(id);
    setReplacing(false);
    window.requestAnimationFrame(() => {
      const { current } = panel;
      const list = current?.previousElementSibling;
      const stacked = list instanceof HTMLElement && current && current.offsetTop > list.offsetTop;
      if (stacked) current.scrollIntoView({ behavior: 'smooth' });
    });
  };
  const focusPanel = () =>
    window.requestAnimationFrame(() =>
      panel.current?.querySelector<HTMLElement>('[data-focusable="true"]')?.focus(),
    );
  const showConnected = !isOpenSource(selected) && connected(selected) && !replacing;
  const serverUrl = request?.provider === selected ? request.serverUrl : undefined;

  return (
    <div>
      <header className="screen-header">
        <h1 className="screen-title">Sources &amp; Connect</h1>
        <button className="btn-ghost" data-focusable="true" onClick={props.onBack}>
          Back to Home
        </button>
      </header>
      <div className="sources-layout">
        <div className="source-list">
          {ENABLED_PROVIDERS.map((id) => {
            const active = activeProvider === id;
            const ready = connected(id);
            return (
              <section key={id} className={selected === id ? 'source-row selected' : 'source-row'}>
                <button
                  data-focusable="true"
                  data-focus-left="nav-sources"
                  data-focus-initial={id === selected}
                  aria-pressed={id === selected}
                  className="source-select"
                  onClick={() => select(id)}
                >
                  {SOURCE_NAMES[id]}
                  <span className={ready ? 'badge ok' : 'badge'}>
                    {active ? 'Active' : isOpenSource(id) ? 'Ready' : ready ? 'Connected' : 'Not linked'}
                  </span>
                </button>
                {ready ? (
                  <button
                    className="btn-secondary source-action"
                    data-focusable="true"
                    disabled={active}
                    aria-label={active ? `${SOURCE_NAMES[id]} active` : `Switch to ${SOURCE_NAMES[id]}`}
                    onClick={() => props.onSwitch(id)}
                  >
                    {active ? 'Active' : 'Switch'}
                  </button>
                ) : (
                  <button
                    className="btn-ghost source-action"
                    data-focusable="true"
                    onClick={() => {
                      select(id);
                      focusPanel();
                    }}
                  >
                    Set up <ChevronRight size={18} />
                  </button>
                )}
              </section>
            );
          })}
        </div>
        <div className="source-panel" ref={panel}>
          {showConnected ? (
            <section className="settings-card source-form">
              <h2>{SOURCE_NAMES[selected]}</h2>
              <p>Connected on this TV</p>
              <button
                data-focusable="true"
                className="btn-danger"
                onClick={() => props.onDisconnect(selected)}
              >
                Disconnect
              </button>
            </section>
          ) : (
            <>
              {replacing && connected(selected) && (
                <p className="panel-note">
                  {SOURCE_NAMES[selected]} is already connected. Connecting again replaces it.
                </p>
              )}
              <SourceSetup
                key={`${selected}-${serverUrl ? request?.nonce : 0}`}
                id={selected}
                props={props}
                serverUrl={serverUrl}
              />
            </>
          )}
          <PhoneRemotePanel companion={props.companion} />
        </div>
      </div>
    </div>
  );
}
