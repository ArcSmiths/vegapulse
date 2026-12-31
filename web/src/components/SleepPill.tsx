import { MoonStar } from 'lucide-react';
import { formatSleep } from './format';
import type { SleepState } from './useSleepTimer';

export function SleepPill({ sleep }: { sleep: SleepState }) {
  const text = formatSleep(sleep.mode, sleep.remainingSec);
  if (!text) return null;
  const words = text.replace(/[\d:]+$/, '');
  return (
    <span className="sleep-pill">
      <MoonStar size={15} aria-hidden="true" />
      <span className="sleep-words">{words}</span>
      {text.slice(words.length)}
    </span>
  );
}
