import {
  PLAYBACK_RATES,
  type AmbientTheme,
  type CrossfadeSeconds,
  type EqPreset,
  type SleepTimerMode,
  type UiPrefs,
} from '../providers/types';
import { ChoiceGroup, type Choice } from './ChoiceGroup';
import { formatSleep } from './format';
import type { SleepState } from './useSleepTimer';

export const THEME_OPTIONS: readonly Choice<AmbientTheme>[] = [
  { value: 'classic', label: 'Classic Glow' },
  { value: 'kinetic', label: 'Kinetic Lyrics' },
  { value: 'vinyl', label: 'Vinyl Turntable' },
  { value: 'hifi', label: 'Hi-Fi VU & Spectrum' },
];
const EQ_OPTIONS: readonly Choice<EqPreset>[] = [
  { value: 'flat', label: 'Flat' },
  { value: 'tv', label: 'TV Speakers' },
  { value: 'bass', label: 'Soundbar Bass' },
  { value: 'vocal', label: 'Vocal Clarity' },
  { value: 'night', label: 'Night Mode' },
];
const CROSSFADE_OPTIONS: readonly Choice<CrossfadeSeconds>[] = [
  { value: 0, label: 'Gapless' },
  { value: 3, label: '3s' },
  { value: 6, label: '6s' },
];
const RATE_OPTIONS = PLAYBACK_RATES.map((value) => ({ value, label: `${value}x` }));
export const ON_OFF: readonly Choice<boolean>[] = [
  { value: false, label: 'Off' },
  { value: true, label: 'On' },
];
const SLEEP_OPTIONS: readonly Choice<SleepTimerMode>[] = [
  { value: 'off', label: 'Off' },
  { value: '15', label: '15m' },
  { value: '30', label: '30m' },
  { value: '45', label: '45m' },
  { value: '60', label: '60m' },
  { value: 'end_of_track', label: 'End of track' },
];

interface PrefsProps {
  prefs: UiPrefs;
  onChange: (change: Partial<UiPrefs>) => void;
  focusLeft?: string;
}

export function SpeedControl({ prefs, onChange, focusLeft }: PrefsProps) {
  return (
    <ChoiceGroup
      label="Playback speed"
      options={RATE_OPTIONS}
      value={prefs.playbackRate}
      onChange={(playbackRate) => onChange({ playbackRate })}
      focusLeft={focusLeft}
    />
  );
}

interface SoundControlsProps extends PrefsProps {
  showSpeed?: boolean;
  initialFocus?: boolean;
}

export function SoundControls({
  prefs,
  onChange,
  focusLeft,
  showSpeed = true,
  initialFocus,
}: SoundControlsProps) {
  return (
    <>
      <ChoiceGroup
        label="Equalizer"
        options={EQ_OPTIONS}
        value={prefs.eqPreset}
        onChange={(eqPreset) => onChange({ eqPreset })}
        focusLeft={focusLeft}
        initialFocus={initialFocus}
      />
      <ChoiceGroup
        label="Between tracks"
        options={CROSSFADE_OPTIONS}
        value={prefs.crossfadeSeconds}
        onChange={(crossfadeSeconds) => onChange({ crossfadeSeconds })}
        focusLeft={focusLeft}
      />
      <ChoiceGroup
        label="ReplayGain"
        hint="Evens out loudness when your files carry ReplayGain tags."
        options={ON_OFF}
        value={prefs.replayGainEnabled}
        onChange={(replayGainEnabled) => onChange({ replayGainEnabled })}
        focusLeft={focusLeft}
      />
      {showSpeed && <SpeedControl prefs={prefs} onChange={onChange} focusLeft={focusLeft} />}
    </>
  );
}

interface SleepControlProps {
  sleep: SleepState;
  /** False when the source cannot stop by itself at the end of a track, or never reaches one. */
  allowEndOfTrack: boolean;
  onChange: (mode: SleepTimerMode) => void;
  focusLeft?: string;
}

export function SleepControl({ sleep, allowEndOfTrack, onChange, focusLeft }: SleepControlProps) {
  return (
    <ChoiceGroup
      label="Sleep timer"
      hint={formatSleep(sleep.mode, sleep.remainingSec) ?? undefined}
      options={
        allowEndOfTrack
          ? SLEEP_OPTIONS
          : SLEEP_OPTIONS.filter(({ value }) => value !== 'end_of_track')
      }
      value={sleep.mode}
      onChange={onChange}
      focusLeft={focusLeft}
    />
  );
}
