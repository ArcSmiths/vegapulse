import { useEffect, useState } from 'react';
import type { AmbientTheme } from '../../providers/types';
import { THEME_OPTIONS } from '../AudioControls';
import { SleepPill } from '../SleepPill';
import type { SleepState } from '../useSleepTimer';
import { ClassicTheme } from './ClassicTheme';
import { HifiTheme } from './HifiTheme';
import { KineticTheme } from './KineticTheme';
import type { AmbientScene } from './types';
import { VinylTheme } from './VinylTheme';

const BAR_MS = 4_000;
const DIM_AFTER_MS = 15_000;
const THEMES = {
  classic: ClassicTheme,
  kinetic: KineticTheme,
  vinyl: VinylTheme,
  hifi: HifiTheme,
};

interface AmbientStageProps {
  scene: AmbientScene;
  theme: AmbientTheme;
  sleep: SleepState;
  /** Lowers the brightness while a sleep timer runs. */
  dimForSleep: boolean;
  /** Changes with every key press or pointer move, which brings the theme bar back. */
  activity: number;
  onThemeChange: (theme: AmbientTheme) => void;
  onExit: () => void;
}

export function AmbientStage({
  scene,
  theme,
  sleep,
  dimForSleep,
  activity,
  onThemeChange,
  onExit,
}: AmbientStageProps) {
  const [barVisible, setBarVisible] = useState(true);
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    setBarVisible(true);
    setIdle(false);
    const bar = window.setTimeout(() => setBarVisible(false), BAR_MS);
    const dim = window.setTimeout(() => setIdle(true), DIM_AFTER_MS);
    return () => {
      window.clearTimeout(bar);
      window.clearTimeout(dim);
    };
  }, [activity]);

  const Theme = THEMES[theme];
  const dimmed = dimForSleep && idle && sleep.mode !== 'off';
  return (
    <div
      className="ambient-screensaver"
      data-theme={theme}
      role="dialog"
      aria-label="Living-room ambient display"
      onClick={onExit}
    >
      <Theme scene={scene} />
      <div className="ambient-sleep">
        <SleepPill sleep={sleep} />
      </div>
      <div className="ambient-dim" data-on={dimmed} />
      <div className="theme-bar" data-visible={barVisible} role="group" aria-label="Ambient theme">
        <div className="theme-bar-options">
          {THEME_OPTIONS.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              tabIndex={-1}
              aria-pressed={value === theme}
              onClick={(event) => {
                event.stopPropagation();
                onThemeChange(value);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="hint-keys">Left or Right changes the theme. Press Back to return.</p>
        <p className="hint-touch">Tap a theme, or tap anywhere else to return.</p>
      </div>
    </div>
  );
}
