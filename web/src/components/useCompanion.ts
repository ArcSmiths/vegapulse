import { useCallback, useEffect, useState } from 'react';
import { isNativeHost, startCompanion, stopCompanion } from '../spotify/auth';
import type { CompanionStatus } from '../spotify/types';
import { toCompanionStatus } from './companion';

const HOST_REPLY_MS = 8_000;

export interface CompanionControls {
  available: boolean;
  status: CompanionStatus;
  starting: boolean;
  start: () => void;
  stop: () => void;
  renewPin: () => void;
}

/** Turns the phone remote on and off. The TV app answers every request with a status event. */
export function useCompanion(): CompanionControls & { receiveStatus: (payload: unknown) => void } {
  const [status, setStatus] = useState(() =>
    toCompanionStatus(window.__VEGA_BRIDGE__?.companionStatus),
  );
  const [starting, setStarting] = useState(false);

  const receiveStatus = useCallback((payload: unknown) => {
    setStatus(toCompanionStatus(payload));
    setStarting(false);
  }, []);
  const start = useCallback(() => {
    setStatus({ active: false });
    setStarting(true);
    startCompanion();
  }, []);
  const stop = useCallback(() => {
    setStarting(false);
    stopCompanion();
  }, []);
  const renewPin = useCallback(() => {
    stopCompanion();
    start();
  }, [start]);

  useEffect(() => {
    if (!starting) return;
    const timer = window.setTimeout(
      () => receiveStatus({ active: false, error: 'Phone Remote did not start. Try again.' }),
      HOST_REPLY_MS,
    );
    return () => window.clearTimeout(timer);
  }, [receiveStatus, starting]);

  return { available: isNativeHost(), status, starting, start, stop, renewPin, receiveStatus };
}
