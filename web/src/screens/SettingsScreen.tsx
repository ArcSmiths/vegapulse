import { useState } from 'react';
import { LogOut, RefreshCw, ShieldCheck, Volume2 } from 'lucide-react';
import { ON_OFF, SleepControl, SoundControls, THEME_OPTIONS } from '../components/AudioControls';
import { ChoiceGroup } from '../components/ChoiceGroup';
import { SOURCE_NAMES, isOpenSource, isSpotify } from '../components/edition';
import { PhoneRemotePanel } from '../components/PhoneRemotePanel';
import type { CompanionControls } from '../components/useCompanion';
import type { SleepState } from '../components/useSleepTimer';
import {
  IS_APPSTORE_EDITION,
  type MusicProviderId,
  type SleepTimerMode,
  type UiPrefs,
} from '../providers/types';
import { getPairingInfo } from '../spotify/auth';
import type { PlayerDiagnostics, SpotifyUserProfile } from '../spotify/types';

interface SettingsScreenProps {
  activeProvider: MusicProviderId | null;
  providerLabel: string;
  /** False when the active source plays outside the built-in audio engine. */
  supportsSound: boolean;
  user: SpotifyUserProfile | null;
  deviceName: string;
  diagnostics: PlayerDiagnostics | null;
  demoMode: boolean;
  prefs: UiPrefs;
  sleep: SleepState;
  companion: CompanionControls;
  onPrefsChange: (change: Partial<UiPrefs>) => void;
  onSleepTimer: (mode: SleepTimerMode) => void;
  onSaveDeviceName: (name: string) => void;
  onActivateAudio: () => void;
  onRefreshDiagnostics: () => void;
  onManageSources: () => void;
  onSignOut: () => void;
}

const LEFT = 'nav-settings';

function SpeakerCards({
  deviceName,
  diagnostics,
  onSaveDeviceName,
  onActivateAudio,
  onRefreshDiagnostics,
}: SettingsScreenProps & { diagnostics: PlayerDiagnostics }) {
  const [draftName, setDraftName] = useState(deviceName);
  const pairing = getPairingInfo();
  const row = (label: string, value: string) => (
    <div className="diag-row">
      <span className="diag-label">{label}</span>
      <span className="diag-value">{value}</span>
    </div>
  );
  return (
    <>
      <section className="settings-card">
        <h2>Spotify Connect Speaker</h2>
        <p>Name shown inside Spotify on your phone, Mac, and other devices.</p>
        <input
          type="text"
          data-focusable="true"
          className="text-input"
          aria-label="Speaker name"
          value={draftName}
          onChange={(e) => setDraftName(e.target.value)}
        />
        <div className="button-row">
          <button
            type="button"
            data-focusable="true"
            className="btn-primary"
            onClick={() => onSaveDeviceName(draftName)}
          >
            Save Name
          </button>
          <button type="button" data-focusable="true" className="btn-secondary" onClick={onActivateAudio}>
            <Volume2 size={18} />
            Re-activate Audio
          </button>
        </div>
      </section>
      <section className="settings-card">
        <div className="card-title-row">
          <ShieldCheck size={22} color="var(--accent)" />
          <h2>Widevine DRM &amp; SDK Diagnostics</h2>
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
        {row('window.isSecureContext', String(diagnostics.isSecureContext))}
        {row('window.origin', diagnostics.origin)}
        {row('Widevine EME (com.widevine.alpha)', diagnostics.widevineDetail)}
        {row(
          'Web Playback SDK',
          diagnostics.sdkReady ? 'Ready' : diagnostics.sdkLoaded ? 'Loaded, offline' : 'Not loaded',
        )}
        {row('Local Connect Device ID', diagnostics.deviceId || 'Pending')}
        {row('Audio Element Activated', diagnostics.audioActivated ? 'Yes' : 'No (press Play on TV)')}
        {row(
          'LAN Pairing Server',
          pairing.lanIp
            ? `http://${pairing.lanIp}:${pairing.port}`
            : diagnostics.httpServerUrl || 'Browser / standalone',
        )}
        {diagnostics.lastError &&
          row(`Last Error (${diagnostics.lastErrorType || 'error'})`, diagnostics.lastError)}
      </section>
    </>
  );
}

export function SettingsScreen(props: SettingsScreenProps) {
  const { activeProvider, providerLabel, supportsSound, user, demoMode, prefs, sleep } = props;
  const { onPrefsChange } = props;
  const account = isSpotify(activeProvider);
  const open = isOpenSource(activeProvider);

  return (
    <div>
      <header className="screen-header">
        <h1 className="screen-title">Settings</h1>
        {demoMode && <span className="badge warn">Preview Mode Active</span>}
      </header>

      <div className="settings-grid">
        <div className="settings-column">
          <section className="settings-card">
            <h2>Sound</h2>
            {!supportsSound && activeProvider && (
              <p>
                {SOURCE_NAMES[activeProvider]} controls its own sound. These settings apply to every
                other source.
              </p>
            )}
            <SoundControls prefs={prefs} onChange={onPrefsChange} focusLeft={LEFT} initialFocus />
          </section>
          <section className="settings-card">
            <h2>Sleep</h2>
            <SleepControl
              sleep={sleep}
              allowEndOfTrack={supportsSound && activeProvider !== 'radio'}
              onChange={props.onSleepTimer}
              focusLeft={LEFT}
            />
          </section>
        </div>

        <div className="settings-column">
          <section className="settings-card">
            <h2>Ambient display</h2>
            <ChoiceGroup
              label="Theme"
              options={THEME_OPTIONS}
              value={prefs.ambientTheme}
              onChange={(ambientTheme) => onPrefsChange({ ambientTheme })}
            />
            <ChoiceGroup
              label="OLED dim to black"
              hint="Dims the ambient display while a sleep timer runs and turns the screen black when it ends."
              options={ON_OFF}
              value={prefs.oledDimOnSleep}
              onChange={(oledDimOnSleep) => onPrefsChange({ oledDimOnSleep })}
            />
          </section>
          <PhoneRemotePanel companion={props.companion} />
          <section className="settings-card">
            <h2>{demoMode ? 'Preview' : 'Active source'}</h2>
            {!demoMode && (
              <div className="diag-row">
                <span className="diag-label">{providerLabel}</span>
                <span className="source-user">
                  {open ? 'No sign-in needed' : user?.display_name || 'Connected'}
                </span>
              </div>
            )}
            {account && (
              <div className="diag-row">
                <span className="diag-label">Plan</span>
                <span className={`badge ${user?.product === 'premium' ? 'ok' : 'warn'}`}>
                  {user?.product || 'unknown'}
                </span>
              </div>
            )}
            <div className="button-row">
              <button
                type="button"
                data-focusable="true"
                className="btn-secondary"
                onClick={props.onManageSources}
              >
                Manage Sources
              </button>
              {!open && (
                <button
                  type="button"
                  data-focusable="true"
                  className="btn-danger"
                  onClick={props.onSignOut}
                >
                  <LogOut size={18} />
                  {demoMode ? 'Exit Preview' : 'Sign Out'}
                </button>
              )}
            </div>
          </section>
          {!IS_APPSTORE_EDITION && account && props.diagnostics && (
            <SpeakerCards {...props} diagnostics={props.diagnostics} />
          )}
        </div>
      </div>
    </div>
  );
}
