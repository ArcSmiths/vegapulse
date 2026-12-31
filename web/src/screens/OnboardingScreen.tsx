import { useState } from 'react';
import { Laptop, Music2, Play, Podcast, RefreshCw, Radio, Server } from 'lucide-react';
import { QrCode } from '../components/QrCode';
import { IS_APPSTORE_EDITION } from '../providers/types';
import {
  SPOTIFY_REDIRECT_URI,
  loadSavedClientId,
  postBridgeMessage,
  saveClientId,
} from '../spotify/auth';
import type { PairingInfo } from '../spotify/types';

export interface AccountPairingProps {
  pairing: PairingInfo;
  onStartTvOAuth: (clientId: string) => void;
  busy: boolean;
  error: string | null;
}

interface OnboardingScreenProps extends AccountPairingProps {
  onEnterDemo: () => void;
  onRadio: () => void;
  onPodcasts: () => void;
  onSources: () => void;
}

export function OnboardingScreen({
  onRadio,
  onPodcasts,
  onSources,
  onEnterDemo,
  ...setup
}: OnboardingScreenProps) {
  return (
    <div className="onboarding-shell">
      <div className="welcome">
        <div className="rail-logo">
          <Music2 size={28} />
        </div>
        <h1 className="screen-title">VegaPulse for your living room.</h1>
        <p className="screen-subtitle">
          Play live stations and podcasts right away, or bring your own music and audiobooks to the TV.
        </p>
        <button data-focusable="true" data-focus-initial="true" className="btn-primary" onClick={onRadio}>
          <Radio /> Listen to Live Radio Now
        </button>
        <button data-focusable="true" className="btn-secondary" onClick={onPodcasts}>
          <Podcast /> Browse Podcasts
        </button>
        <button data-focusable="true" className="btn-secondary" onClick={onSources}>
          <Server /> Connect Your Server
        </button>
        <button data-focusable="true" className="btn-ghost" onClick={onEnterDemo}>
          <Play /> Explore Preview Mode
        </button>
      </div>
      {IS_APPSTORE_EDITION ? (
        <section className="onboarding-card source-form">
          <h2>Bring your own library</h2>
          <dl className="source-guide">
            <dt>Plex</dt>
            <dd>Link your account with a short code at plex.tv/link.</dd>
            <dt>Jellyfin</dt>
            <dd>Enter your server address and approve Quick Connect on another device.</dd>
            <dt>Navidrome and Subsonic</dt>
            <dd>Sign in with your username and password.</dd>
            <dt>Audiobookshelf</dt>
            <dd>Pick up books and podcasts where you left off.</dd>
          </dl>
        </section>
      ) : (
        <AccountPairing {...setup} />
      )}
    </div>
  );
}

/** Full edition only. Every use sits behind `IS_APPSTORE_EDITION`, which drops it from that bundle. */
export function AccountPairing({ pairing, onStartTvOAuth, busy, error }: AccountPairingProps) {
  const [clientId, setClientId] = useState<string>(() => loadSavedClientId());
  const pin = pairing.pin && /^\d{6}$/.test(pairing.pin) ? pairing.pin : '------';
  const expiresLabel = pairing.expiresAtMs
    ? `Expires at ${new Date(pairing.expiresAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
    : 'Single use, valid for 10 minutes';
  const signIn = () => {
    const trimmed = clientId.trim();
    if (!trimmed) return;
    saveClientId(trimmed);
    onStartTvOAuth(trimmed);
  };

  return (
    <div className="account-setup">
      {error && <p role="alert">{error}</p>}
      <section className="onboarding-card">
        <div className="card-title-row">
          <Laptop size={24} color="var(--accent)" />
          <h2>Pair Spotify from your Mac</h2>
          {pairing.isNativeHost && (
            <button
              type="button"
              data-focusable="true"
              className="btn-ghost"
              onClick={() => postBridgeMessage('ROTATE_PIN')}
            >
              <RefreshCw size={14} />
              New PIN
            </button>
          )}
        </div>
        <p>
          Add <span className="code-chip">{SPOTIFY_REDIRECT_URI}</span> as a redirect URI in your Spotify
          Developer app. Spotify Premium is required.
        </p>
        <p>
          With your Fire TV Stick connected over VDA, run <span className="code-chip">npm run pair</span>{' '}
          on your Mac and enter this PIN:
        </p>
        <div className="pairing-row">
          <div>
            <div className="pin-display" aria-label={`Pairing PIN ${pin}`}>
              {Array.from(pin, (digit, index) => (
                <div key={index} className="pin-digit">
                  {digit}
                </div>
              ))}
            </div>
            <p className="fine-print">
              Sent over VDA loopback (127.0.0.1:{pairing.port}). {expiresLabel}.
            </p>
          </div>
          <figure className="dashboard-qr">
            <QrCode
              text="https://developer.spotify.com/dashboard"
              label="QR code for the Spotify developer dashboard"
            />
            <figcaption>Spotify Dashboard</figcaption>
          </figure>
        </div>
      </section>

      <section className="onboarding-card">
        <h2>Or sign in on the TV</h2>
        <p>Paste your Spotify Client ID. The sign-in window never needs a Client Secret.</p>
        <input
          type="text"
          data-focusable="true"
          className="text-input"
          aria-label="Spotify Client ID"
          placeholder="Spotify Client ID"
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
        />
        <button
          type="button"
          data-focusable="true"
          className="btn-secondary"
          disabled={busy || !clientId.trim()}
          onClick={signIn}
        >
          {busy ? 'Opening Spotify Login...' : 'Sign in with Spotify'}
        </button>
      </section>
    </div>
  );
}
