import { describe, expect, it } from 'vitest';
import type { ProviderTrack } from '../providers/types';
import { formatClock, formatLength, formatSleep, listeningProgress } from './format';

const episode = (extra: Partial<ProviderTrack>): ProviderTrack => ({
  id: 'e',
  uri: 'podcasts:episode:e',
  name: 'Episode',
  duration_ms: 3_600_000,
  artists: [],
  album: { id: 'a', name: 'Show', uri: '', images: [] },
  audioQuality: { contentType: 'podcast' },
  ...extra,
});

describe('time labels', () => {
  it('adds hours only when they are needed', () => {
    expect(formatClock(245_000)).toBe('4:05');
    expect(formatClock(3_729_000)).toBe('1:02:09');
    expect(formatLength(48 * 60_000)).toBe('48 min');
    expect(formatLength(72 * 60_000)).toBe('1 hr 12 min');
  });
  it('describes the sleep timer', () => {
    expect(formatSleep('off', null)).toBeNull();
    expect(formatSleep('15', 899)).toBe('Sleep in 14:59');
    expect(formatSleep('end_of_track', null)).toBe('Sleep after this track');
  });
});

describe('listeningProgress', () => {
  it('shows how much of an episode is left', () => {
    expect(listeningProgress(episode({ resumeMs: 900_000 }))).toEqual({
      percent: 25,
      label: '45 min left',
    });
    expect(listeningProgress(episode({}))).toBeNull();
  });
  it('names the chapter of a book instead of a percentage', () => {
    const book = episode({
      resumeMs: 5_000,
      audioQuality: { contentType: 'audiobook' },
      chapters: [
        { title: 'One', startMs: 0 },
        { title: 'Two', startMs: 4_000 },
      ],
      chapterIndex: 1,
    });
    expect(listeningProgress(book)).toEqual({ percent: null, label: 'Continue at Two' });
  });
});
