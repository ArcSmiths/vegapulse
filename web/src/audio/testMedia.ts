import { vi } from 'vitest';

/** jsdom cannot play media. This mock tracks the paused state and the element that played last. */
export function mockMedia() {
  const media: { current: HTMLMediaElement; playTo: (sec: number) => void; end: () => void } = {
    current: document.createElement('audio'),
    playTo(sec) {
      media.current.currentTime = sec;
      media.current.dispatchEvent(new Event('timeupdate'));
    },
    end() {
      media.current.dispatchEvent(new Event('ended'));
    },
  };
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (
    this: HTMLMediaElement,
  ) {
    media.current = this;
    Object.defineProperty(this, 'paused', { value: false, configurable: true });
    this.dispatchEvent(new Event('playing'));
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    Object.defineProperty(this, 'paused', { value: true, configurable: true });
  });
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  return media;
}

/** Gives each test its own empty storage. */
export function mockLocalStorage() {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
    get length() {
      return data.size;
    },
  });
}
