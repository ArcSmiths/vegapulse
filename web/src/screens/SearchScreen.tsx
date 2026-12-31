import type { MusicProviderId } from '../providers/types';
import { useEffect, useState } from 'react';
import { Delete, Space, Trash2 } from 'lucide-react';
import { MediaCard } from '../components/MediaCard';
import type { CollectionRef, SpotifySearchResults, SpotifyTrack } from '../spotify/types';
import { formatDuration } from '../utils/ambientColor';

interface SearchScreenProps {
  activeProvider: MusicProviderId | null;
  providerLabel: string;
  supportsFavorites: boolean;
  onSearch: (query: string) => Promise<SpotifySearchResults>;
  onPlayTrack: (track: SpotifyTrack, list: SpotifyTrack[]) => void;
  onOpenCollection: (collection: CollectionRef) => void;
}

const KEYS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('');

export function SearchScreen({
  activeProvider,
  providerLabel,
  onSearch,
  onPlayTrack,
  onOpenCollection,
}: SearchScreenProps) {
  const radio = activeProvider === 'radio';
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SpotifySearchResults>({
    tracks: [],
    albums: [],
    artists: [],
    playlists: [],
  });
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setResults({ tracks: [], albums: [], artists: [], playlists: [] });
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      onSearch(trimmed)
        .then((res) => {
          if (!cancelled) {
            setResults(res);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setResults({ tracks: [], albums: [], artists: [], playlists: [] });
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 320);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, onSearch]);

  const hasResults =
    results.tracks.length > 0 ||
    results.albums.length > 0 ||
    results.playlists.length > 0 ||
    results.artists.length > 0;

  return (
    <div>
      <header className="screen-header">
        <div>
          <div className="screen-eyebrow">{providerLabel}</div>
          <h1 className="screen-title">Search</h1>
        </div>
      </header>

      <div className="search-layout">
        <div className="search-panel">
          <input
            type="text"
            data-focusable="true"
            data-focus-left="nav-search"
            className="search-input-box"
            placeholder={radio ? 'Station name or genre...' : 'Songs, albums, playlists...'}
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
          {!query.trim() ? (
            <div className="empty-state" style={{ padding: '72px 36px' }}>
              <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 8 }}>
                {radio ? 'Find a radio station' : 'Find tracks, albums, and playlists'}
              </div>
              <div style={{ fontSize: 16 }}>
                Use your Fire TV D-pad on the keypad or type with a connected keyboard.
              </div>
            </div>
          ) : loading ? (
            <div className="empty-state">
              Searching {providerLabel} for &ldquo;{query}&rdquo;...
            </div>
          ) : !hasResults ? (
            <div className="empty-state">No matches found for &ldquo;{query}&rdquo;.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 32 }}>
              {results.tracks.length > 0 && (
                <section>
                  <h2 className="section-heading">{radio ? 'Stations' : 'Tracks'}</h2>
                  <div className="track-list">
                    {(radio ? results.tracks : results.tracks.slice(0, 8)).map((track, idx) => (
                      <button
                        key={track.id}
                        type="button"
                        data-focusable="true"
                        className="track-row"
                        onClick={() => onPlayTrack(track, results.tracks)}
                      >
                        <div className="track-index">{idx + 1}</div>
                        {track.album.images[0]?.url ? (
                          <img src={track.album.images[0].url} alt="" className="track-art" />
                        ) : (
                          <div className="track-art media-card-placeholder" />
                        )}
                        <div className="track-meta">
                          <div className="track-title">{track.name}</div>
                          <div className="track-artist">{track.artists.map((a) => a.name).join(', ')}</div>
                        </div>
                        <div className="track-album">{track.album.name}</div>
                        <div className="track-duration">
                          {radio ? 'LIVE' : formatDuration(track.duration_ms)}
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {results.albums.length > 0 && (
                <section>
                  <h2 className="section-heading">Albums</h2>
                  <div
                    className="card-grid"
                    style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))' }}
                  >
                    {results.albums.slice(0, 6).map((album) => (
                      <MediaCard
                        key={album.id}
                        title={album.name}
                        subtitle={(album.artists ?? []).map((a) => a.name).join(', ')}
                        imageUrl={album.images[0]?.url}
                        onClick={() =>
                          onOpenCollection({
                            kind: 'album',
                            id: album.id,
                            title: album.name,
                            subtitle: (album.artists ?? []).map((a) => a.name).join(', '),
                            uri: album.uri,
                            imageUrl: album.images[0]?.url ?? null,
                          })
                        }
                      />
                    ))}
                  </div>
                </section>
              )}

              {results.playlists.length > 0 && (
                <section>
                  <h2 className="section-heading">Playlists</h2>
                  <div
                    className="card-grid"
                    style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))' }}
                  >
                    {results.playlists.slice(0, 6).map((pl) => (
                      <MediaCard
                        key={pl.id}
                        title={pl.name}
                        subtitle={pl.owner.display_name || `${pl.tracksTotal} tracks`}
                        imageUrl={pl.images[0]?.url}
                        onClick={() =>
                          onOpenCollection({
                            kind: 'playlist',
                            id: pl.id,
                            title: pl.name,
                            subtitle: pl.description || `${pl.tracksTotal} tracks`,
                            uri: pl.uri,
                            imageUrl: pl.images[0]?.url ?? null,
                          })
                        }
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
