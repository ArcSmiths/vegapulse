import { useState } from 'react';
import { Heart } from 'lucide-react';
import {
  albumCard,
  albumRef,
  favoritesRef,
  labelsFor,
  playlistCard,
  playlistRef,
} from '../components/labels';
import { MediaCard } from '../components/MediaCard';
import type { MusicProviderId } from '../providers/types';
import type { CollectionRef, SpotifyAlbum, SpotifyPlaylistSummary } from '../spotify/types';

interface LibraryScreenProps {
  activeProvider: MusicProviderId | null;
  supportsFavorites: boolean;
  playlists: SpotifyPlaylistSummary[];
  albums: SpotifyAlbum[];
  likedCount: number;
  onOpenCollection: (collection: CollectionRef) => void;
}

export function LibraryScreen({
  activeProvider,
  supportsFavorites,
  playlists,
  albums,
  likedCount,
  onOpenCollection,
}: LibraryScreenProps) {
  const labels = labelsFor(activeProvider);
  const [tab, setTab] = useState<'playlists' | 'albums'>(
    activeProvider === 'podcasts' ? 'albums' : 'playlists',
  );
  const tabs = [
    { id: 'playlists' as const, label: labels.playlists, count: playlists.length + Number(supportsFavorites) },
    { id: 'albums' as const, label: labels.albums, count: albums.length },
  ];
  if (activeProvider === 'podcasts') tabs.reverse();
  const favorites = favoritesRef(likedCount, labels);

  return (
    <div>
      <header className="screen-header">
        <h1 className="screen-title">Library</h1>
        {activeProvider !== 'radio' && (
          <div className="button-row">
            {tabs.map(({ id, label, count }, i) => (
              <button
                key={id}
                type="button"
                data-focusable="true"
                data-focus-initial={i === 0 || undefined}
                data-focus-left={i === 0 ? 'nav-library' : undefined}
                className={tab === id ? 'btn-primary' : 'btn-secondary'}
                aria-pressed={tab === id}
                onClick={() => setTab(id)}
              >
                {label} ({count})
              </button>
            ))}
          </div>
        )}
      </header>

      {tab === 'playlists' ? (
        <div className="card-grid">
          {supportsFavorites && (
            <button
              type="button"
              data-focusable="true"
              data-focus-left="nav-library"
              className="media-card"
              onClick={() => onOpenCollection(favorites)}
            >
              <span className="media-card-art-wrap favorites-art">
                <Heart size={64} color="#fff" fill="currentColor" />
              </span>
              <span className="media-card-title">{favorites.title}</span>
              <span className="media-card-sub">{favorites.subtitle}</span>
            </button>
          )}
          {!supportsFavorites && playlists.length === 0 && (
            <div className="empty-state">No {labels.playlists.toLowerCase()} yet.</div>
          )}
          {playlists.map((playlist) => (
            <MediaCard
              key={playlist.id}
              {...playlistCard(playlist, labels)}
              onClick={() => onOpenCollection(playlistRef(playlist, labels))}
            />
          ))}
        </div>
      ) : albums.length === 0 ? (
        <div className="empty-state">
          {labels.spoken ? 'Nothing here yet. Use Search to add some.' : 'No saved albums yet.'}
        </div>
      ) : (
        <div className="card-grid">
          {albums.map((album, i) => (
            <MediaCard
              key={album.id}
              {...albumCard(album)}
              focusLeft={i === 0 ? 'nav-library' : undefined}
              onClick={() => onOpenCollection(albumRef(album))}
            />
          ))}
        </div>
      )}
    </div>
  );
}
