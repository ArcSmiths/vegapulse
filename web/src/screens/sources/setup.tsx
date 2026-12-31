import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProvidersBridgeState } from '../../providers/types';

export type ConnectSource = <K extends Exclude<keyof ProvidersBridgeState, 'radio' | 'podcasts'>>(
  id: K,
  config: NonNullable<ProvidersBridgeState[K]>,
) => void;

let deviceId: string;
/** Identifies this TV to servers for as long as the app is open. */
export function getDeviceId() {
  const part = (n: number) => n.toString(36);
  return (deviceId ||= Array.from(crypto.getRandomValues(new Uint32Array(4)), part).join('-'));
}

export function waitForPoll(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const cancel = () => {
      window.clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, 2500);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

const UNREACHABLE = 'Could not reach that server. Check the address and your network connection.';
/** Browsers report an unreachable or blocked server as a bare TypeError. */
const describe = (error: unknown, unreachable: string) =>
  error instanceof TypeError
    ? unreachable
    : error instanceof Error
      ? error.message
      : 'Unable to connect.';

/** Runs one cancellable request at a time and stops it when the form closes. */
export function useSetupRequest(unreachable = UNREACHABLE) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const cancel = useCallback(() => {
    active.current?.abort();
    setBusy(false);
  }, []);
  const run = useCallback(
    async (task: (signal: AbortSignal) => Promise<void> | void) => {
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      setBusy(true);
      setError('');
      try {
        await task(controller.signal);
      } catch (err) {
        if (!controller.signal.aborted) setError(describe(err, unreachable));
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    },
    [unreachable],
  );
  return { busy, error, setError, cancel, run };
}

interface FieldProps {
  name: string;
  label: string;
  type?: 'text' | 'url' | 'password';
  defaultValue?: string;
  optional?: boolean;
  disabled?: boolean;
}

export function Field({ name, label, type = 'text', optional, ...rest }: FieldProps) {
  return (
    <input
      className="text-input"
      name={name}
      aria-label={label}
      placeholder={label}
      data-focusable="true"
      type={type}
      required={!optional}
      autoComplete="off"
      {...rest}
    />
  );
}
