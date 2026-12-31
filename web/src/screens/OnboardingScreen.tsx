import { useState } from 'react';
import { Laptop, Music2, Play, RefreshCw, ShieldCheck, Tv } from 'lucide-react';
import { DashboardQrSvg } from '../components/DashboardQrSvg';
import {
  SPOTIFY_REDIRECT_URI,
  loadSavedClientId,
  postBridgeMessage,
  saveClientId,
} from '../spotify/auth';
import type { PairingInfo, PlayerDiagnostics } from '../spotify/types';

interface OnboardingScreenProps {
  diagnostics: PlayerDiagnostics;
  pairing: PairingInfo;
  onStartTvOAuth: (clientId: string) => void;
  onEnterDemo: () => void;
  busy: boolean;
  error: string | null;
}

export function OnboardingScreen({
  diagnostics,
  pairing,
  onStartTvOAuth,
  onEnterDemo,
  busy,
  error,
}: OnboardingScreenProps) {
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
    <div className="onboarding-shell">
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 22 }}>
          <div className="rail-logo" style={{ width: 58, height: 58 }}>
            <Music2 size={32} strokeWidth={2.4} />
          </div>
          <span className="badge ok">Vega OS • 10-Foot Player</span>
        </div>

        <h1 className="screen-title" style={{ fontSize: 64, maxWidth: 680 }}>
          VegaPulse for your living room.
        </h1>
        <p className="screen-subtitle" style={{ fontSize: 22, maxWidth: 620, lineHeight: 1.45, marginTop: 18 }}>
          Full remote navigation, album-art ambient glow, and native Widevine playback over Spotify Connect.
          No typing passwords on your Fire TV remote.
        </p>
        <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 10, maxWidth: 620 }}>
          Unofficial open-source client by ArcSmiths. Not affiliated with Spotify or Amazon.
        </p>

        <div style={{ display: 'flex', gap: 16, marginTop: 32, flexWrap: 'wrap' }}>
          <span className={`badge ${diagnostics.isSecureContext ? 'ok' : 'warn'}`}>
            <ShieldCheck size={15} />
            {diagnostics.isSecureContext ? 'Secure Context Active' : 'Non-Secure Origin'}
          </span>
          <span
            className={`badge ${
              diagnostics.widevineSupported === true
                ? 'ok'
                : diagnostics.widevineSupported === false
                  ? 'error'
                  : 'warn'
            }`}
          >
            <Tv size={15} />
            {diagnostics.widevineSupported === true
              ? 'Widevine DRM Ready'
              : diagnostics.widevineSupported === false
                ? 'Widevine Unavailable'
                : 'Checking Widevine...'}
          </span>
        </div>

        <div style={{ display: 'flex', gap: 16, marginTop: 40, flexWrap: 'wrap' }}>
          <button
            type="button"
            data-focusable="true"
            data-focus-initial="true"
            className="btn-primary"
            onClick={onEnterDemo}
          >
            <Play size={20} fill="currentColor" />
            Explore Preview Mode
          </button>
        </div>

        {error && (
          <div
            style={{
              marginTop: 22,
              padding: '14px 18px',
              borderRadius: 14,
              background: 'rgba(255, 91, 110, 0.14)',
              border: '1px solid rgba(255, 91, 110, 0.4)',
              color: '#ffb4bd',
              fontSize: 16,
              maxWidth: 620,
            }}
          >
            {error}
          </div>
        )}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
        <section className="onboarding-card">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <Laptop size={24} color="var(--accent)" />
              <h2 style={{ margin: 0, fontSize: 24, fontWeight: 700 }}>Pair from your Mac (Recommended)</h2>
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
            1. Add redirect URI <span className="code-chip" style={{ padding: '2px 7px', fontSize: 13 }}>{SPOTIFY_REDIRECT_URI}</span> in your Spotify Developer app (Premium required).
          </p>
          <p style={{ margin: '8px 0 0 0', color: 'var(--text-secondary)', fontSize: 15, lineHeight: 1.45 }}>
            2. With your Fire TV Stick connected via VDA, run <span className="code-chip" style={{ padding: '2px 7px', fontSize: 13 }}>npm run pair</span> on your Mac and enter this single-use PIN:
          </p>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 18, marginTop: 18 }}>
            <div style={{ minWidth: 0 }}>
              <div className="pin-display" aria-label={`Pairing PIN ${displayPin}`} style={{ gap: 10, margin: '0 0 12px 0' }}>
                {displayPin.split('').map((digit, index) => (
                  <div key={index} className="pin-digit" style={{ width: 58, height: 72, fontSize: 32 }}>
                    {digit}
                  </div>
                ))}
              </div>
              <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                Sent over VDA loopback (127.0.0.1:{pairing.port}). {expiresLabel}.
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <DashboardQrSvg size={98} />
              <span style={{ fontSize: 11, color: 'var(--text-muted)', textAlign: 'center' }}>
                Spotify Dashboard
              </span>
            </div>
          </div>
        </section>

        <section className="onboarding-card" style={{ padding: 28 }}>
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
    </div>
  );
}
