import { useState } from 'react';
import { formatClock } from '../../components/format';
import { QrCode } from '../../components/QrCode';
import { useNow } from '../../components/useNow';
import {
  PlexError,
  connectPlexServer,
  createPlexPin,
  discoverPlexServers,
  pollPlexPin,
  verifyPlexMusicLibrary,
  type PlexPin,
  type PlexServer,
} from '../../providers/plexProvider';
import { loadProviderConfig, normalizeServerUrl } from '../../providers/storage';
import { Field, getDeviceId, useSetupRequest, waitForPoll, type ConnectSource } from './setup';

interface PlexSetupProps {
  serverUrl?: string;
  onConnect: ConnectSource;
}

const EXPIRED = 'This Plex code expired. Request a new one.';
/** Plex lists every address of a server separately. People choose a server, not an address. */
function groupServers(addresses: PlexServer[]): PlexServer[][] {
  const groups = new Map<string, PlexServer[]>();
  for (const address of addresses) {
    const id = address.machineIdentifier || address.serverUrl;
    groups.set(id, [...(groups.get(id) ?? []), address]);
  }
  return [...groups.values()];
}
async function waitForApproval(pin: PlexPin, clientId: string, signal: AbortSignal) {
  while (Date.now() < pin.expiresAt) {
    await waitForPoll(signal);
    try {
      const token = await pollPlexPin(pin.id, clientId, signal);
      signal.throwIfAborted();
      if (token) return token;
    } catch (error) {
      const temporary = error instanceof TypeError || error instanceof PlexError;
      if (signal.aborted || !temporary) throw error;
    }
  }
  throw new Error(EXPIRED);
}

function PinStep({ pin }: { pin: PlexPin }) {
  const now = useNow(1000);
  return (
    <div className="pair-grid">
      <QrCode text={pin.linkUrl} label="QR code for plex.tv/link" />
      <div className="pair-steps">
        <p>Scan with your phone, or open this page on any device:</p>
        <strong className="pair-url">plex.tv/link</strong>
        <p>Sign in to Plex and enter this code:</p>
        <strong className="pair-code" role="status" aria-label={`Code ${pin.code}`}>
          {Array.from(pin.code, (letter, index) => (
            <span key={index}>{letter}</span>
          ))}
        </strong>
        <p>Waiting for approval. Code expires in {formatClock(pin.expiresAt - now)}.</p>
      </div>
    </div>
  );
}

export function PlexSetup({ serverUrl, onConnect }: PlexSetupProps) {
  const [manual, setManual] = useState(Boolean(serverUrl));
  const [pin, setPin] = useState<PlexPin | null>(null);
  const [servers, setServers] = useState<PlexServer[][]>([]);
  const { busy, error, setError, cancel, run } = useSetupRequest();
  const [clientId] = useState(() => loadProviderConfig('plex')?.clientId ?? getDeviceId());

  const cancellable = busy || servers.length > 0;
  const reset = () => {
    cancel();
    setPin(null);
    setServers([]);
    setError('');
  };
  const connect = async (addresses: PlexServer[], signal: AbortSignal) => {
    const config = await connectPlexServer(addresses, clientId, signal);
    signal.throwIfAborted();
    onConnect('plex', config);
  };
  const startPin = () =>
    void run(async (signal) => {
      setServers([]);
      try {
        const next = await createPlexPin(clientId, signal);
        signal.throwIfAborted();
        setPin(next);
        const token = await waitForApproval(next, clientId, signal);
        const found = groupServers(await discoverPlexServers(token, clientId, signal));
        signal.throwIfAborted();
        if (found.length > 1) setServers(found);
        else await connect(found.flat(), signal);
      } finally {
        if (!signal.aborted) setPin(null);
      }
    });
  const connectManually = (form: HTMLFormElement) =>
    void run(async (signal) => {
      const data = new FormData(form);
      const address = normalizeServerUrl(String(data.get('serverUrl') ?? ''));
      if (!address) throw new Error('Enter an HTTP or HTTPS server address.');
      const config = {
        serverUrl: address,
        authToken: String(data.get('authToken') ?? '').trim(),
        clientId,
        serverName: new URL(address).hostname,
      };
      await verifyPlexMusicLibrary(config, signal);
      signal.throwIfAborted();
      onConnect('plex', config);
    });

  return (
    <form
      className="settings-card source-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        if (manual) connectManually(event.currentTarget);
        else startPin();
      }}
    >
      <h2>Plex</h2>
      {manual ? (
        <>
          <Field name="serverUrl" label="Server URL" type="url" defaultValue={serverUrl} disabled={busy} />
          <Field name="authToken" label="X-Plex-Token" type="password" disabled={busy} />
        </>
      ) : pin ? (
        <PinStep pin={pin} />
      ) : servers.length > 0 ? (
        <>
          <p>Choose the server that holds your music.</p>
          <div className="server-list">
            {servers.map((addresses) => {
              const { machineIdentifier, serverUrl: url, name, owned } = addresses[0];
              return (
                <button
                  key={machineIdentifier || url}
                  type="button"
                  data-focusable="true"
                  className="drawer-row"
                  onClick={() => void run((signal) => connect(addresses, signal))}
                >
                  <strong>{name}</strong>
                  <span>
                    {owned ? 'Your server' : 'Shared with you'}
                    {addresses.some(({ local }) => local) ? ', on a local network' : ', remote'}
                  </span>
                </button>
              );
            })}
          </div>
        </>
      ) : (
        <p>Link your account with a short code. You never type your Plex password on the TV.</p>
      )}
      {error && <p role="alert">{error}</p>}
      {cancellable ? (
        <button type="button" data-focusable="true" className="btn-secondary" onClick={reset}>
          Cancel
        </button>
      ) : (
        <button type="submit" data-focusable="true" className="btn-primary">
          {manual ? 'Connect' : 'Get a Plex code'}
        </button>
      )}
      {!cancellable && (
        <button
          type="button"
          data-focusable="true"
          className="btn-ghost"
          onClick={() => {
            setError('');
            setManual(!manual);
          }}
        >
          {manual ? 'Use a Plex code' : 'Enter server address and token'}
        </button>
      )}
    </form>
  );
}
