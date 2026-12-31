import { useRef, useState } from 'react';
import { Search } from 'lucide-react';
import {
  DEFAULT_PODCAST_FEEDS,
  parseOpml,
  type PodcastsProvider,
} from '../../providers/podcastsProvider';
import { loadProviderConfig } from '../../providers/storage';
import type { PodcastFeed } from '../../providers/types';
import { Field, useSetupRequest } from './setup';

export type RunWithPodcasts = <T>(task: (podcasts: PodcastsProvider) => T | Promise<T>) => Promise<T>;

interface PodcastSetupProps {
  onPodcasts: RunWithPodcasts;
  onFindPodcasts: () => void;
}

export function PodcastSetup({ onPodcasts, onFindPodcasts }: PodcastSetupProps) {
  const { busy, error, cancel, run } = useSetupRequest('Could not load that podcast feed.');
  const [status, setStatus] = useState('');
  const opml = useRef<HTMLTextAreaElement>(null);
  const feeds = loadProviderConfig('podcasts')?.feeds ?? DEFAULT_PODCAST_FEEDS;
  const suggested = DEFAULT_PODCAST_FEEDS.filter(({ id }) => !feeds.some((feed) => feed.id === id));

  const change = (task: (signal: AbortSignal) => Promise<string>) => {
    setStatus('');
    void run(async (signal) => {
      const message = await task(signal);
      if (!signal.aborted) setStatus(message);
    });
  };
  const add = (url: string, form?: HTMLFormElement) =>
    change(async (signal) => {
      const feed = await onPodcasts((podcasts) => podcasts.addFeedUrl(url, signal));
      if (!signal.aborted) form?.reset();
      return `Added ${feed.title}`;
    });
  const importOpml = () =>
    change(async () => {
      const xml = opml.current?.value ?? '';
      const { added, left } = await onPodcasts((podcasts) => ({
        added: podcasts.importOpml(xml),
        left: parseOpml(xml).filter(({ id }) => !podcasts.isSubscribed(id)).length,
      }));
      if (!added) return 'No new podcasts found';
      const imported = `Imported ${added} ${added === 1 ? 'podcast' : 'podcasts'}`;
      if (left) return `${imported}. There is no room for ${left} more.`;
      if (opml.current) opml.current.value = '';
      return imported;
    });
  const row = (feed: PodcastFeed, label: string, action: () => void) => (
    <div className="diag-row" key={feed.id}>
      <span>{feed.title}</span>
      <button
        type="button"
        data-focusable="true"
        className="btn-ghost"
        aria-label={`${label} ${feed.title}`}
        disabled={busy}
        onClick={action}
      >
        {label}
      </button>
    </div>
  );

  return (
    <section className="settings-card source-form">
      <h2>Podcasts</h2>
      <p>No sign-in needed. Search for shows, paste a feed address or import from another app.</p>
      <button type="button" data-focusable="true" className="btn-primary" onClick={onFindPodcasts}>
        <Search size={20} /> Search podcasts
      </button>
      <form
        className="inline-form"
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          if (!busy) add(String(new FormData(form).get('feedUrl') ?? ''), form);
        }}
      >
        <Field name="feedUrl" label="Podcast RSS address" disabled={busy} />
        {busy ? (
          <button type="button" data-focusable="true" className="btn-secondary" onClick={cancel}>
            Cancel
          </button>
        ) : (
          <button type="submit" data-focusable="true" className="btn-secondary">
            Add feed
          </button>
        )}
      </form>
      <textarea
        ref={opml}
        className="text-input opml-input"
        aria-label="OPML from another podcast app"
        placeholder="Paste OPML from another podcast app"
        data-focusable="true"
        spellCheck={false}
        disabled={busy}
      />
      <button
        type="button"
        data-focusable="true"
        className="btn-secondary"
        disabled={busy}
        onClick={importOpml}
      >
        Import OPML
      </button>
      {error && <p role="alert">{error}</p>}
      {status && <p role="status">{status}</p>}
      <div>
        {feeds.length > 0 && <h3>Subscribed ({feeds.length})</h3>}
        {feeds.map((feed) =>
          row(feed, 'Unsubscribe', () =>
            change(async () => {
              await onPodcasts((podcasts) => podcasts.unsubscribe(feed.id));
              return `Unsubscribed from ${feed.title}`;
            }),
          ),
        )}
      </div>
      {suggested.length > 0 && (
        <div>
          <h3>Suggested</h3>
          {suggested.map((feed) => row(feed, 'Subscribe', () => add(feed.url)))}
        </div>
      )}
    </section>
  );
}
