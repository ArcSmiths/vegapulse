import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { MusicProviderAdapter, SleepTimerMode } from '../providers/types';

export interface SleepState {
  mode: SleepTimerMode;
  /** Null when the timer is off or waits for the end of the track. */
  remainingSec: number | null;
}

/** Only the built-in audio engine can stop at the end of a track, and a live stream never ends. */
export const canSleepAtTrackEnd = (adapter: MusicProviderAdapter | null) =>
  Boolean(adapter?.setSleepTimer && adapter.supportsSeek);

const OFF: SleepState = { mode: 'off', remainingSec: null };
/** The audio engine fades out and pauses by itself. Waiting a moment longer lets it finish first. */
const ENGINE_GRACE_MS = 1_000;

/**
 * Keeps one deadline for the whole app, so changing the source does not restart the countdown. Sources
 * with the built-in audio engine also run their own timer, which fades the sound before it pauses.
 */
export function useSleepTimer(
  adapterRef: RefObject<MusicProviderAdapter | null>,
  pausePlayback: () => void,
) {
  const [sleep, setSleep] = useState<SleepState>(OFF);
  const [endedAt, setEndedAt] = useState<number | null>(null);
  const current = useRef<{ mode: SleepTimerMode; deadline: number | null }>({
    mode: 'off',
    deadline: null,
  });
  const pauseRef = useRef(pausePlayback);
  pauseRef.current = pausePlayback;

  const read = useCallback(() => {
    const { mode, deadline } = current.current;
    const remainingSec =
      deadline === null ? null : Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    setSleep((prev) =>
      prev.mode === mode && prev.remainingSec === remainingSec ? prev : { mode, remainingSec },
    );
  }, []);

  const setSleepTimer = useCallback(
    (mode: SleepTimerMode) => {
      const timed = mode !== 'off' && mode !== 'end_of_track';
      current.current = { mode, deadline: timed ? Date.now() + Number(mode) * 60_000 : null };
      setEndedAt(null);
      adapterRef.current?.setSleepTimer?.(mode);
      read();
    },
    [adapterRef, read],
  );

  /** Pass to an adapter as `onSleepTimerChange`. Only the end of a timer matters here. */
  const onAdapterSleepChange = useCallback(
    (_remainingSec: number | null, mode: SleepTimerMode) => {
      if (mode !== 'off' || current.current.mode === 'off') return;
      current.current = { mode: 'off', deadline: null };
      setEndedAt(Date.now());
      read();
    },
    [read],
  );

  /** Carries a running timer over to another source. Pass null for one without an adapter. */
  const reapplySleepTimer = useCallback(
    (adapter: MusicProviderAdapter | null) => {
      const { mode, deadline } = current.current;
      if (mode === 'end_of_track' && !canSleepAtTrackEnd(adapter)) setSleepTimer('off');
      else if (deadline !== null)
        adapter?.setSleepTimer?.(mode, Math.max(0, deadline - Date.now()));
      else if (mode !== 'off') adapter?.setSleepTimer?.(mode);
    },
    [setSleepTimer],
  );

  const wake = useCallback(() => setEndedAt(null), []);

  const timed = sleep.remainingSec !== null;
  useEffect(() => {
    if (!timed) return;
    const timer = window.setInterval(() => {
      const { deadline } = current.current;
      if (deadline === null || Date.now() < deadline + ENGINE_GRACE_MS) {
        read();
        return;
      }
      setSleepTimer('off');
      setEndedAt(Date.now());
      pauseRef.current();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [read, setSleepTimer, timed]);

  return {
    sleep,
    sleepEnded: endedAt !== null,
    setSleepTimer,
    onAdapterSleepChange,
    reapplySleepTimer,
    wake,
  };
}
