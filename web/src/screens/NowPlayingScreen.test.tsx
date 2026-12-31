// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NowPlayingScreen } from './NowPlayingScreen';
import type { PlaybackState } from '../spotify/types';

const SAMPLE_PLAYBACK: PlaybackState = {
  isPlaying: true,
  progressMs: 12_000,
  durationMs: 180_000,
  shuffleState: false,
  repeatState: 'off',
  track: {
    id: 't1',
    uri: 'spotify:track:t1',
    name: 'Late Frame',
    duration_ms: 180_000,
    artists: [{ id: 'a1', name: 'Kairo', uri: 'spotify:artist:a1' }],
    album: { id: 'al1', name: 'Midnight', uri: 'spotify:album:al1', images: [] },
  },
  device: {
    id: 'dev1',
    name: 'Fire TV Stick 4K',
    type: 'TV',
    is_active: true,
    volume_percent: 100,
  },
  contextUri: null,
  updatedAt: Date.now(),
};

describe('NowPlayingScreen lyrics and ambient mode', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('opens synced lyrics drawer and highlights active line', () => {
    const onDrawerOpenChange = vi.fn();
    act(() => {
      root.render(
        <NowPlayingScreen
          playback={SAMPLE_PLAYBACK}
          displayPositionMs={12_000}
          devices={[]}
          queue={[]}
          isLiked={false}
          lyrics={{
            instrumental: false,
            source: 'lrclib',
            plain: null,
            synced: [
              { timeMs: 5_000, text: 'First line' },
              { timeMs: 10_000, text: 'Active line' },
              { timeMs: 20_000, text: 'Next line' },
            ],
          }}
          lyricsLoading={false}
          ambientMode={false}
          onEnterAmbient={vi.fn()}
          onExitAmbient={vi.fn()}
          onDrawerOpenChange={onDrawerOpenChange}
          onTogglePlay={vi.fn()}
          onPrevious={vi.fn()}
          onNext={vi.fn()}
          onSeekRelative={vi.fn()}
          onToggleShuffle={vi.fn()}
          onCycleRepeat={vi.fn()}
          onToggleLike={vi.fn()}
          onSelectDevice={vi.fn()}
          onRefreshConnect={vi.fn()}
          onPlayTrack={vi.fn()}
        />,
      );
    });

    const lyricsBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Lyrics'),
    );
    expect(lyricsBtn).toBeDefined();
    act(() => {
      lyricsBtn?.click();
    });

    expect(onDrawerOpenChange).toHaveBeenLastCalledWith(true);
    const active = container.querySelector('.lyric-line.active');
    expect(active?.textContent).toBe('Active line');
  });

  it('renders ambient screensaver with active lyric and calls onExitAmbient on click', () => {
    const onExitAmbient = vi.fn();
    act(() => {
      root.render(
        <NowPlayingScreen
          playback={SAMPLE_PLAYBACK}
          displayPositionMs={12_000}
          devices={[]}
          queue={[]}
          isLiked={false}
          lyrics={{
            instrumental: false,
            source: 'lrclib',
            plain: null,
            synced: [
              { timeMs: 10_000, text: 'Active line' },
              { timeMs: 20_000, text: 'Next line' },
            ],
          }}
          lyricsLoading={false}
          ambientMode
          onEnterAmbient={vi.fn()}
          onExitAmbient={onExitAmbient}
          onTogglePlay={vi.fn()}
          onPrevious={vi.fn()}
          onNext={vi.fn()}
          onSeekRelative={vi.fn()}
          onToggleShuffle={vi.fn()}
          onCycleRepeat={vi.fn()}
          onToggleLike={vi.fn()}
          onSelectDevice={vi.fn()}
          onRefreshConnect={vi.fn()}
          onPlayTrack={vi.fn()}
        />,
      );
    });

    const stage = container.querySelector<HTMLElement>('.ambient-screensaver');
    expect(stage).not.toBeNull();
    expect(container.querySelector('.ambient-lyric-current')?.textContent).toBe('Active line');
    expect(container.querySelector('.ambient-lyric-next')?.textContent).toBe('Next line');

    act(() => {
      stage?.click();
    });
    expect(onExitAmbient).toHaveBeenCalledTimes(1);
  });

  it('shows live status or lossless quality with provider-specific controls', () => {
    const props = {
      displayPositionMs: 0, devices: [], queue: [], isLiked: false, lyrics: null,
      lyricsLoading: false, ambientMode: false, supportsDevices: false,
      onEnterAmbient: vi.fn(), onExitAmbient: vi.fn(), onTogglePlay: vi.fn(),
      onPrevious: vi.fn(), onNext: vi.fn(), onSeekRelative: vi.fn(), onToggleShuffle: vi.fn(),
      onCycleRepeat: vi.fn(), onToggleLike: vi.fn(), onSelectDevice: vi.fn(),
      onRefreshConnect: vi.fn(), onPlayTrack: vi.fn(),
    };
    const radio = {
      ...SAMPLE_PLAYBACK,
      track: { ...SAMPLE_PLAYBACK.track!, audioQuality: { isLive: true } },
    };
    act(() => root.render(<NowPlayingScreen {...props} playback={radio} supportsSeek={false} />));
    expect(container.querySelector('.live-bar')?.textContent).toBe('LIVE');
    expect(container.querySelector('.np-timeline')).toBeNull();
    expect(container.textContent).not.toContain('Devices');
    const lossless = {
      ...SAMPLE_PLAYBACK,
      track: { ...SAMPLE_PLAYBACK.track!, audioQuality: {
        codec: 'flac', bitDepth: 24, sampleRateHz: 96000, directPlay: true,
      } },
    };
    act(() => root.render(<NowPlayingScreen {...props} playback={lossless} supportsFavorites={false} />));
    expect(container.textContent).toContain('FLAC 24-bit / 96 kHz Direct Play');
    expect(container.textContent).not.toContain('Save');
    expect(container.querySelector('.np-timeline')).not.toBeNull();
    const audio = { getAudioLevel: () => 0.5, getAudioSpectrum: () => [] };
    act(() => root.render(<NowPlayingScreen {...props} playback={lossless} ambientMode audio={audio} />));
    expect(container.textContent).toContain('FLAC 24-bit / 96 kHz Direct Play');
    expect(container.querySelectorAll('.signal-bars i')).toHaveLength(24);
    act(() => root.render(<NowPlayingScreen {...props} playback={lossless} ambientMode audio={null} />));
    expect(container.querySelector('.signal-bars')).toBeNull();
  });
});
