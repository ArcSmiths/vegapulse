import { useState } from 'react';
import { Laptop, Music2, Play, RefreshCw, Radio, Server } from 'lucide-react';
import { DashboardQrSvg } from '../components/DashboardQrSvg';
import { SPOTIFY_REDIRECT_URI, loadSavedClientId, postBridgeMessage, saveClientId } from '../spotify/auth';
import { IS_APPSTORE_EDITION } from '../providers/types';
import type { PairingInfo } from '../spotify/types';

export interface SpotifySetupProps {
  pairing: PairingInfo;
  onStartTvOAuth: (clientId: string) => void;
  busy: boolean;
  error: string | null;
}

interface OnboardingScreenProps extends SpotifySetupProps {
  onEnterDemo: () => void;
  onRadio: () => void;
  onSources: () => void;
}

export function OnboardingScreen({ onRadio, onSources, onEnterDemo, ...setup }: OnboardingScreenProps) {
  return (
    <div className="onboarding-shell">
      <div className="welcome">
        <div className="rail-logo">
          <Music2 size={28} />
        </div>
        <h1 className="screen-title">VegaPulse for your living room.</h1>
        <p className="screen-subtitle">
          Tune in to live stations without an account, or bring your own music to the TV.
        </p>
        <button data-focusable="true" data-focus-initial="true" className="btn-primary" onClick={onRadio}>
          <Radio /> Listen to Live Radio Now
        </button>
        <button data-focusable="true" className="btn-secondary" onClick={onSources}>
          <Server /> Connect Jellyfin / Navidrome
        </button>
        <button data-focusable="true" className="btn-ghost" onClick={onEnterDemo}>
          <Play /> Explore Preview Mode
        </button>
      </div>
      {IS_APPSTORE_EDITION ? (
        <section className="onboarding-card source-form">
          <h2>Live Radio</h2>
          <p>Browse SomaFM, search stations or add a stream URL.</p>
          <h2>Jellyfin</h2>
          <p>Enter your server address and approve Quick Connect on another device.</p>
          <h2>Navidrome</h2>
          <p>Sign in to your Subsonic-compatible server with your username and password.</p>
        </section>
      ) : (
        <SpotifySetup {...setup} />
      )}
    </div>
  );
}

export function SpotifySetup({ pairing, onStartTvOAuth, busy, error }: SpotifySetupProps) {
  const [clientId, setClientId] = useState<string>(() => loadSavedClientId());
  const displayPin = pairing.pin && /^\d{6}$/.test(pairing.pin) ? pairing.pin : '------';
  const expiresLabel = pairing.expiresAtMs
    ? `Expires at ${new Date(pairing.expiresAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
    : 'Single-use, 10-minute lifetime';

  const handleTvSignIn = () => {
    const trimmed = clientId.trim();
    if (!trimmed) return;
    saveClientId(trimmed);
    onStartTvOAuth(trimmed);
  };

  return (
    <div className="spotify-setup">
      {error && <p role="alert">{error}</p>}
      <section className="onboarding-card">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            marginBottom: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <Laptop size={24} color="var(--accent)" />
            <h2 style={{ margin: 0, fontSize: 24, fontWeight: 700 }}>Pair Spotify from your Mac</h2>
          </div>
          {pairing.isNativeHost && (
            <button
              type="button"
              data-focusable="true"
              className="btn-ghost"
              style={{ padding: '8px 14px', fontSize: 13 }}
              onClick={() => postBridgeMessage('ROTATE_PIN')}
            >
              <RefreshCw size={14} />
              New PIN
            </button>
          )}
        </div>
        <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 15, lineHeight: 1.45 }}>
          1. Add redirect URI{' '}
          <span className="code-chip" style={{ padding: '2px 7px', fontSize: 13 }}>
            {SPOTIFY_REDIRECT_URI}
          </span>{' '}
          in your Spotify Developer app (Premium required).
        </p>
        <p style={{ margin: '8px 0 0 0', color: 'var(--text-secondary)', fontSize: 15, lineHeight: 1.45 }}>
          2. With your Fire TV Stick connected via VDA, run{' '}
          <span className="code-chip" style={{ padding: '2px 7px', fontSize: 13 }}>
            npm run pair
          </span>{' '}
          on your Mac and enter this single-use PIN:
        </p>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 18,
            marginTop: 18,
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div
              className="pin-display"
              aria-label={`Pairing PIN ${displayPin}`}
              style={{ gap: 10, margin: '0 0 12px 0' }}
            >
              {displayPin.split('').map((digit, index) => (
                <div key={index} className="pin-digit">
                  {digit}
                </div>
              ))}
            </div>
            <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
              Sent over VDA loopback (127.0.0.1:{pairing.port}). {expiresLabel}.
            </div>
          </div>
          <div
            style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, flexShrink: 0 }}
          >
            <DashboardQrSvg size={98} />
            <span style={{ fontSize: 11, color: 'var(--text-muted)', textAlign: 'center' }}>
              Spotify Dashboard
            </span>
          </div>
        </div>
      </section>

      <section className="onboarding-card">
        <h3 style={{ margin: '0 0 8px 0', fontSize: 20, fontWeight: 700 }}>Or sign in directly on TV</h3>
        <p style={{ margin: '0 0 14px 0', fontSize: 14, color: 'var(--text-secondary)' }}>
          Paste your Spotify Client ID (isolated PKCE login window, no Client Secret required).
        </p>
        <input
          type="text"
          data-focusable="true"
          className="text-input"
          placeholder="Spotify Client ID"
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
          style={{ marginBottom: 14 }}
        />
        <button
          type="button"
          data-focusable="true"
          className="btn-secondary"
          disabled={busy || !clientId.trim()}
          style={{ opacity: busy || !clientId.trim() ? 0.55 : 1 }}
          onClick={handleTvSignIn}
        >
          {busy ? 'Opening Spotify Login...' : 'Sign in with Spotify'}
        </button>
      </section>
    </div>
  );
}
