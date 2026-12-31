import type { MusicProviderId } from '../providers/types';
import { useState } from 'react';
import { LogOut, RefreshCw, ShieldCheck, Volume2 } from 'lucide-react';
import type { PlayerDiagnostics, SpotifyUserProfile } from '../spotify/types';
import { getPairingInfo } from '../spotify/auth';

interface SettingsScreenProps {
  activeProvider: MusicProviderId | null;
  providerLabel: string;
  supportsFavorites: boolean;
  user: SpotifyUserProfile | null;
  deviceName: string;
  diagnostics: PlayerDiagnostics;
  demoMode: boolean;
  onSaveDeviceName: (name: string) => void;
  onActivateAudio: () => void;
  onRefreshDiagnostics: () => void;
  onSignOut: () => void;
}

export function SettingsScreen({
  activeProvider,
  providerLabel,
  user,
  deviceName,
  diagnostics,
  demoMode,
  onSaveDeviceName,
  onActivateAudio,
  onRefreshDiagnostics,
  onSignOut,
}: SettingsScreenProps) {
  const [draftName, setDraftName] = useState(deviceName);
  const spotify = activeProvider === 'spotify';
  const pairing = getPairingInfo();

  return (
    <div>
      <header className="screen-header">
        <div>
          <div className="screen-eyebrow">System & Playback</div>
          <h1 className="screen-title">Settings</h1>
        </div>
        {demoMode && <span className="badge warn">Preview Mode Active</span>}
      </header>

      <div className="settings-grid">
        <section className="settings-card">
          <h2 style={{ margin: '0 0 14px 0', fontSize: 22 }}>{providerLabel} Account</h2>
          <div className="diag-row">
            <span className="diag-label">Display Name</span>
            <span className="diag-value">
              {user?.display_name || (activeProvider === 'radio' ? 'No login required' : providerLabel)}
            </span>
          </div>
          {spotify && (
            <>
              <div className="diag-row">
                <span className="diag-label">Plan Tier</span>
                <span className={`badge ${user?.product === 'premium' ? 'ok' : 'warn'}`}>
                  {user?.product || 'unknown'}
                </span>
              </div>
              <div className="diag-row">
                <span className="diag-label">Country</span>
                <span className="diag-value">{user?.country || 'n/a'}</span>
              </div>
            </>
          )}
          <div style={{ display: 'flex', gap: 12, marginTop: 22, flexWrap: 'wrap' }}>
            <button
              type="button"
              data-focusable="true"
              data-focus-left="nav-settings"
              className={activeProvider === 'radio' ? 'btn-secondary' : 'btn-danger'}
              onClick={onSignOut}
            >
              {activeProvider !== 'radio' && <LogOut size={18} />}
              {demoMode ? 'Exit Preview & Pair' : activeProvider === 'radio' ? 'Manage Sources' : 'Sign Out'}
            </button>
          </div>
        </section>

        {spotify && (
          <>
            <section className="settings-card">
              <h2 style={{ margin: '0 0 14px 0', fontSize: 22 }}>Spotify Connect Speaker</h2>
              <p style={{ margin: '0 0 14px 0', fontSize: 15, color: 'var(--text-secondary)' }}>
                Name shown inside Spotify on your phone, Mac, and other devices.
              </p>
              <input
                type="text"
                data-focusable="true"
                data-focus-initial="true"
                className="text-input"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                style={{ marginBottom: 14 }}
              />
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  data-focusable="true"
                  className="btn-primary"
                  onClick={() => onSaveDeviceName(draftName)}
                >
                  Save Name
                </button>
                <button
                  type="button"
                  data-focusable="true"
                  className="btn-secondary"
                  onClick={onActivateAudio}
                >
                  <Volume2 size={18} />
                  Re-activate Audio
                </button>
              </div>
            </section>

            <section className="settings-card" style={{ gridColumn: '1 / -1' }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 14,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <ShieldCheck size={22} color="var(--accent)" />
                  <h2 style={{ margin: 0, fontSize: 22 }}>Widevine DRM & SDK Diagnostics</h2>
                </div>
                <button
                  type="button"
                  data-focusable="true"
                  className="btn-ghost"
                  onClick={onRefreshDiagnostics}
                >
                  <RefreshCw size={16} />
                  Re-probe
                </button>
              </div>

              <div className="diag-row">
                <span className="diag-label">window.isSecureContext</span>
                <span className={`badge ${diagnostics.isSecureContext ? 'ok' : 'error'}`}>
                  {String(diagnostics.isSecureContext)}
                </span>
              </div>
              <div className="diag-row">
                <span className="diag-label">window.origin</span>
                <span className="diag-value">{diagnostics.origin}</span>
              </div>
              <div className="diag-row">
                <span className="diag-label">Widevine EME (com.widevine.alpha)</span>
                <span className="diag-value">{diagnostics.widevineDetail}</span>
              </div>
              <div className="diag-row">
                <span className="diag-label">Web Playback SDK Loaded / Ready</span>
                <span
                  className={`badge ${diagnostics.sdkReady ? 'ok' : diagnostics.sdkLoaded ? 'warn' : 'error'}`}
                >
                  {diagnostics.sdkLoaded ? 'Loaded' : 'Not loaded'} /{' '}
                  {diagnostics.sdkReady ? 'Ready' : 'Offline'}
                </span>
              </div>
              <div className="diag-row">
                <span className="diag-label">Local Connect Device ID</span>
                <span className="diag-value">{diagnostics.deviceId || 'Pending'}</span>
              </div>
              <div className="diag-row">
                <span className="diag-label">Audio Element Activated</span>
                <span className="diag-value">
                  {diagnostics.audioActivated ? 'Yes' : 'No (press Play on TV)'}
                </span>
              </div>
              <div className="diag-row">
                <span className="diag-label">LAN Pairing Server</span>
                <span className="diag-value">
                  {pairing.lanIp
                    ? `http://${pairing.lanIp}:${pairing.port}`
                    : diagnostics.httpServerUrl || 'Browser / standalone'}
                  {pairing.pin ? ` (PIN ${pairing.pin})` : ''}
                </span>
              </div>
              {diagnostics.lastError && (
                <div className="diag-row">
                  <span className="diag-label">Last Error ({diagnostics.lastErrorType || 'error'})</span>
                  <span className="diag-value" style={{ color: '#ff8e9c' }}>
                    {diagnostics.lastError}
                  </span>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
