import { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { authorizeAppleMusic } from '../providers/appleMusicProvider';
import {
  authenticateByName,
  authenticateWithQuickConnect,
  initiateQuickConnect,
  pollQuickConnect,
} from '../providers/jellyfinProvider';
import { ping } from '../providers/subsonicProvider';
import { loadProviderConfig, normalizeServerUrl } from '../providers/storage';
import {
  ENABLED_PROVIDERS,
  IS_APPSTORE_EDITION,
  PROVIDER_DISPLAY_NAMES,
  type MusicProviderId,
  type AppleMusicAuthConfig,
  type JellyfinAuthConfig,
  type SubsonicAuthConfig,
} from '../providers/types';
import { postBridgeMessage } from '../spotify/auth';
import { SpotifySetup, type SpotifySetupProps } from './OnboardingScreen';

interface SourcesProps extends SpotifySetupProps {
  activeProvider: MusicProviderId | null;
  spotifyConnected: boolean;
  onSwitch: (id: MusicProviderId) => void;
  onDisconnect: (id: MusicProviderId) => void;
  onBack: () => void;
  onConnectJellyfin: (config: JellyfinAuthConfig) => void;
  onConnectSubsonic: (config: SubsonicAuthConfig) => void;
  onConnectApple: (config: AppleMusicAuthConfig) => void;
  onAddStation: (name: string, url: string, genre: string) => void;
  onRemoveStation: (id: string) => void;
}

const names = { ...PROVIDER_DISPLAY_NAMES, radio: 'Live Radio', subsonic: 'Subsonic / Navidrome' };
let deviceId: string;
function getDeviceId() {
  const part = (n: number) => n.toString(36);
  return (deviceId ||= Array.from(crypto.getRandomValues(new Uint32Array(4)), part).join('-'));
}

function waitForPoll(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const cancel = () => {
      window.clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, 2500);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

function SourceSetup({ id, props }: { id: MusicProviderId; props: SourcesProps }) {
  const [passwordMode, setPasswordMode] = useState(false);
  const [developerToken, setDeveloperToken] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  function cancel() {
    request.current?.abort();
    setBusy(false);
    setCode('');
  }

  async function submit(form: HTMLFormElement, browser = false) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const data = new FormData(form);
    const field = (key: string) => String(data.get(key) ?? '');
    setBusy(true);
    setError('');
    try {
      if (id === 'radio') {
        props.onAddStation(field('name'), field('streamUrl'), field('genre'));
        form.reset();
      } else if (!IS_APPSTORE_EDITION && id === 'apple') {
        const token = developerToken.trim();
        const musicUserToken = browser ? await authorizeAppleMusic(token) : field('musicUserToken').trim();
        if (!signal.aborted) props.onConnectApple({ developerToken: token, musicUserToken });
      } else {
        const serverUrl = normalizeServerUrl(field('serverUrl'));
        if (!serverUrl) throw new Error('Enter an HTTP or HTTPS server address.');
        const username = field('username').trim();
        const password = field('password');
        if (id === 'subsonic') {
          const config = { serverUrl, username, password };
          await ping(config);
          if (!signal.aborted) props.onConnectSubsonic(config);
        } else if (passwordMode) {
          const config = await authenticateByName(serverUrl, username, password, getDeviceId());
          if (!signal.aborted) props.onConnectJellyfin(config);
        } else {
          const device = getDeviceId();
          const { Code, Secret } = await initiateQuickConnect(serverUrl, device);
          signal.throwIfAborted();
          if (!Secret || !/^[a-z0-9]{6}$/i.test(Code)) throw new Error('Quick Connect is unavailable.');
          setCode(Code);
          while (!signal.aborted) {
            await waitForPoll(signal);
            const result = await pollQuickConnect(serverUrl, Secret, device);
            signal.throwIfAborted();
            if (!result.Authenticated) continue;
            const config = await authenticateWithQuickConnect(serverUrl, Secret, device);
            if (!signal.aborted) props.onConnectJellyfin(config);
            break;
          }
        }
      }
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : 'Unable to connect.');
    } finally {
      if (!signal.aborted) {
        setBusy(false);
        setCode('');
      }
    }
  }

  if (!IS_APPSTORE_EDITION && id === 'spotify') return <SpotifySetup {...props} />;
  const quick = id === 'jellyfin' && !passwordMode;
  const input = (name: string, label: string, type = 'text') => (
    <input
      key={name}
      className="text-input"
      name={name}
      aria-label={label}
      placeholder={label}
      data-focusable="true"
      type={type}
      required={name !== 'genre'}
      disabled={busy}
      autoComplete="off"
    />
  );
  return (
    <form
      className="settings-card source-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) void submit(event.currentTarget);
      }}
    >
      <h2>{id === 'radio' ? 'Custom Stream URL' : names[id]}</h2>
      {id === 'radio' ? (
        <>
          {input('name', 'Station name')}
          {input('streamUrl', 'Stream URL', 'url')}
          {input('genre', 'Genre (optional)')}
        </>
      ) : !IS_APPSTORE_EDITION && id === 'apple' ? (
        <>
          <p>
            Run <code>npm run pair:apple</code> on your Mac and enter the TV PIN, or enter both tokens below.
          </p>
          <strong className="source-code">
            {props.pairing.pin && /^\d{6}$/.test(props.pairing.pin) ? props.pairing.pin : '------'}
          </strong>
          {props.pairing.isNativeHost && (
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
          {input('musicUserToken', 'Music User Token', 'password')}
          {!props.pairing.isNativeHost && developerToken.trim() && (
            <button
              type="button"
              className="btn-secondary"
              data-focusable="true"
              disabled={busy}
              onClick={(e) => void submit(e.currentTarget.form!, true)}
            >
              Authorize in Browser
            </button>
          )}
        </>
      ) : (
        <>
          {input('serverUrl', 'Server URL', 'url')}
          {quick ? (
            <p>Approve the code in Jellyfin under Settings / Quick Connect.</p>
          ) : (
            <>
              {input('username', 'Username')}
              {input('password', 'Password', 'password')}
              {id === 'subsonic' && <p>Your password is stored on this device for server requests.</p>}
            </>
          )}
          {code && (
            <strong className="source-code" role="status">
              {code}
            </strong>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {busy ? (
        <button type="button" data-focusable="true" className="btn-secondary" onClick={cancel}>
          Cancel
        </button>
      ) : (
        <button type="submit" data-focusable="true" className="btn-primary">
          {quick ? 'Start Quick Connect' : id === 'radio' ? 'Add station' : 'Connect'}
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
      {id === 'radio' &&
        loadProviderConfig('radio')?.customStations.map((station) => (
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
    </form>
  );
}

export function SourcesScreen(props: SourcesProps) {
  const panel = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<MusicProviderId>(props.activeProvider ?? 'jellyfin');
  const connected = (id: MusicProviderId) =>
    id === 'spotify' ? props.spotifyConnected : id === 'radio' || Boolean(loadProviderConfig(id));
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
            const active = props.activeProvider === id;
            const ready = connected(id);
            return (
              <section key={id} className={selected === id ? 'source-row selected' : 'source-row'}>
                <button
                  data-focusable="true"
                  data-focus-left="nav-sources"
                  data-focus-initial={id === selected}
                  aria-pressed={id === selected}
                  className="source-select"
                  onClick={() => setSelected(id)}
                >
                  {names[id]}
                  <span className={ready ? 'badge ok' : 'badge'}>
                    {active ? 'Active' : id === 'radio' ? 'Ready' : ready ? 'Connected' : 'Not linked'}
                  </span>
                </button>
                {ready ? (
                  <button
                    className="btn-secondary source-action"
                    data-focusable="true"
                    disabled={active}
                    aria-label={active ? names[id] + ' active' : 'Switch to ' + names[id]}
                    onClick={() => props.onSwitch(id)}
                  >
                    {active ? 'Active' : 'Switch'}
                  </button>
                ) : (
                  <button
                    className="btn-ghost source-action"
                    data-focusable="true"
                    onClick={() => {
                      setSelected(id);
                      window.requestAnimationFrame(() =>
                        panel.current?.querySelector<HTMLElement>('[data-focusable="true"]')?.focus(),
                      );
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
          {selected !== 'radio' && connected(selected) ? (
            <section className="settings-card source-form">
              <h2>{names[selected]}</h2>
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
            <SourceSetup key={selected} id={selected} props={props} />
          )}
        </div>
      </div>
    </div>
  );
}
