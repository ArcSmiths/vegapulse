import { loginAudiobookshelf } from '../../providers/audiobookshelfProvider';
import { normalizeServerUrl } from '../../providers/storage';
import { Field, useSetupRequest, type ConnectSource } from './setup';

const APP_ORIGIN = 'http://127.0.0.1:18888';
const UNREACHABLE =
  'Audiobookshelf did not answer. Check the address, then check the allowed origins setting below.';

interface AudiobookshelfSetupProps {
  serverUrl?: string;
  onConnect: ConnectSource;
}

export function AudiobookshelfSetup({ serverUrl, onConnect }: AudiobookshelfSetupProps) {
  const { busy, error, cancel, run } = useSetupRequest(UNREACHABLE);

  const login = (form: HTMLFormElement) => {
    const data = new FormData(form);
    const password = String(data.get('password') ?? '');
    const passwordInput = form.elements.namedItem('password');
    if (passwordInput instanceof HTMLInputElement) passwordInput.value = '';
    void run(async (signal) => {
      const address = normalizeServerUrl(String(data.get('serverUrl') ?? ''));
      if (!address) throw new Error('Enter an HTTP or HTTPS server address.');
      const username = String(data.get('username') ?? '').trim();
      const config = await loginAudiobookshelf(address, username, password, signal);
      signal.throwIfAborted();
      onConnect('audiobookshelf', config);
    });
  };

  return (
    <form
      className="settings-card source-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) login(event.currentTarget);
      }}
    >
      <h2>Audiobookshelf</h2>
      <Field name="serverUrl" label="Server URL" type="url" defaultValue={serverUrl} disabled={busy} />
      <Field name="username" label="Username" disabled={busy} />
      <Field name="password" label="Password" type="password" disabled={busy} />
      <p className="fine-print">
        VegaPulse exchanges your password for a sign-in token and does not store the password.
      </p>
      {error && <p role="alert">{error}</p>}
      {busy ? (
        <button type="button" data-focusable="true" className="btn-secondary" onClick={cancel}>
          Cancel
        </button>
      ) : (
        <button type="submit" data-focusable="true" className="btn-primary">
          Connect
        </button>
      )}
      <div className="setup-note">
        <h3>Allow VegaPulse on your server first</h3>
        <dl>
          <dt>2.28 and newer</dt>
          <dd>
            In the server settings, add <code>{APP_ORIGIN}</code> to the allowed origins, or start the
            server with <code>ALLOW_CORS=1</code>.
          </dd>
          <dt>2.27</dt>
          <dd>
            Start the server with <code>ALLOW_CORS=1</code>.
          </dd>
          <dt>2.26 and earlier</dt>
          <dd>
            Update Audiobookshelf, or put it behind a reverse proxy that adds CORS headers for{' '}
            <code>{APP_ORIGIN}</code>.
          </dd>
        </dl>
      </div>
    </form>
  );
}
