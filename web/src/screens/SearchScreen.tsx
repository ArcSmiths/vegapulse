import { useEffect, useState } from 'react';
import { Delete, Space, Trash2 } from 'lucide-react';
import { albumCard, albumRef, labelsFor, playlistCard, playlistRef } from '../components/labels';
import { MediaCard } from '../components/MediaCard';
import { TrackRow } from '../components/TrackRow';
import type { MusicProviderId } from '../providers/types';
import type { CollectionRef, SpotifySearchResults, SpotifyTrack } from '../spotify/types';

interface SearchScreenProps {
  activeProvider: MusicProviderId | null;
  providerLabel: string;
  onSearch: (query: string) => Promise<SpotifySearchResults>;
  onPlayTrack: (track: SpotifyTrack, list: SpotifyTrack[]) => void;
  onOpenCollection: (collection: CollectionRef) => void;
}

const KEYS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('');
const NO_RESULTS: SpotifySearchResults = { tracks: [], albums: [], artists: [], playlists: [] };

export function SearchScreen({
  activeProvider,
  providerLabel,
  onSearch,
  onPlayTrack,
  onOpenCollection,
}: SearchScreenProps) {
  const labels = labelsFor(activeProvider);
  const radio = activeProvider === 'radio';
  const [query, setQuery] = useState('');
  const [results, setResults] = useState(NO_RESULTS);
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setResults(NO_RESULTS);
      setStatus('idle');
      return;
    }
    let cancelled = false;
    setStatus('loading');
    const timer = window.setTimeout(() => {
      onSearch(trimmed).then(
        (found) => {
          if (cancelled) return;
          setResults(found);
          setStatus('ready');
        },
        () => {
          if (cancelled) return;
          setResults(NO_RESULTS);
          setStatus('error');
        },
      );
    }, 320);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, onSearch]);

  const { tracks, albums, playlists } = results;
  const trackSection = tracks.length > 0 && (
    <section key="tracks">
      <h2 className="section-heading">{labels.search}</h2>
      <div className="track-list">
        {(radio ? tracks : tracks.slice(0, 8)).map((track, i) => (
          <TrackRow
            key={track.uri}
            track={track}
            index={i}
            onPlay={() => onPlayTrack(track, tracks)}
          />
        ))}
      </div>
    </section>
  );
  const albumSection = albums.length > 0 && (
    <section key="albums">
      <h2 className="section-heading">
        {activeProvider === 'podcasts' ? 'Shows' : labels.albums}
      </h2>
      <div className="card-grid compact">
        {albums.slice(0, labels.spoken ? 15 : 6).map((album) => (
          <MediaCard
            key={album.id}
            {...albumCard(album)}
            onClick={() => onOpenCollection(albumRef(album))}
          />
        ))}
      </div>
    </section>
  );

  return (
    <div>
      <header className="screen-header">
        <h1 className="screen-title">Search</h1>
      </header>

      <div className="search-layout">
        <div className="search-panel">
          <input
            type="text"
            data-focusable="true"
            data-focus-left="nav-search"
            className="search-input-box"
            aria-label={`Search ${providerLabel}`}
            placeholder={labels.searchHint}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="osk-grid">
            {KEYS.map((key, idx) => (
              <button
                key={key}
                type="button"
                data-focusable="true"
                data-focus-initial={idx === 0 ? 'true' : undefined}
                data-focus-left={idx % 6 === 0 ? 'nav-search' : undefined}
                className="osk-key"
                onClick={() => setQuery((prev) => prev + key.toLowerCase())}
              >
                {key}
              </button>
            ))}
          </div>
          <div className="osk-actions">
            <button
              type="button"
              data-focusable="true"
              data-focus-left="nav-search"
              className="osk-key"
              onClick={() => setQuery((prev) => prev + ' ')}
            >
              <Space size={20} style={{ marginRight: 6 }} />
              Space
            </button>
            <button
              type="button"
              data-focusable="true"
              className="osk-key"
              aria-label="Backspace"
              onClick={() => setQuery((prev) => prev.slice(0, -1))}
            >
              <Delete size={20} />
            </button>
            <button
              type="button"
              data-focusable="true"
              className="osk-key"
              aria-label="Clear search"
              onClick={() => setQuery('')}
            >
              <Trash2 size={18} />
            </button>
          </div>
        </div>

        <div>
          {status === 'idle' ? (
            <div className="empty-state">
              <h2>{labels.searchTitle}</h2>
              <p>Use your remote on the keypad or type with a connected keyboard.</p>
            </div>
          ) : status === 'loading' ? (
            <div className="empty-state" role="status">
              Searching {providerLabel} for &ldquo;{query}&rdquo;...
            </div>
          ) : status === 'error' ? (
            <div className="empty-state" role="alert">
              Search did not work. Check the connection and try again.
            </div>
          ) : !tracks.length && !albums.length && !playlists.length ? (
            <div className="empty-state">No matches found for &ldquo;{query}&rdquo;.</div>
          ) : (
            <div className="search-results">
              {labels.spoken ? [albumSection, trackSection] : [trackSection, albumSection]}
              {playlists.length > 0 && (
                <section>
                  <h2 className="section-heading">{labels.playlists}</h2>
                  <div className="card-grid compact">
                    {playlists.slice(0, 6).map((playlist) => (
                      <MediaCard
                        key={playlist.id}
                        {...playlistCard(playlist, labels)}
                        onClick={() => onOpenCollection(playlistRef(playlist, labels))}
                      />
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
