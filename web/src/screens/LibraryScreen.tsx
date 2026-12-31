import type { MusicProviderId } from '../providers/types';
import { useState } from 'react';
import { Heart } from 'lucide-react';
import { MediaCard } from '../components/MediaCard';
import type { CollectionRef, SpotifyAlbum, SpotifyPlaylistSummary } from '../spotify/types';

interface LibraryScreenProps {
  activeProvider: MusicProviderId | null;
  providerLabel: string;
  supportsFavorites: boolean;
  playlists: SpotifyPlaylistSummary[];
  albums: SpotifyAlbum[];
  likedCount: number;
  onOpenCollection: (collection: CollectionRef) => void;
}

export function LibraryScreen({
  activeProvider,
  providerLabel,
  supportsFavorites,
  playlists,
  albums,
  likedCount,
  onOpenCollection,
}: LibraryScreenProps) {
  const [tab, setTab] = useState<'playlists' | 'albums'>('playlists');

  const radio = activeProvider === 'radio';
  const favorites = radio ? 'Favorite Stations' : 'Liked Songs';
  const itemLabel = radio ? 'stations' : 'tracks';
  return (
    <div>
      <header className="screen-header">
        <div>
          <div className="screen-eyebrow">{providerLabel}</div>
          <h1 className="screen-title">Library</h1>
        </div>
        {!radio && (
          <div style={{ display: 'flex', gap: 12 }}>
            <button
              type="button"
              data-focusable="true"
              data-focus-initial="true"
              data-focus-left="nav-library"
              className={tab === 'playlists' ? 'btn-primary' : 'btn-secondary'}
              onClick={() => setTab('playlists')}
            >
              Playlists ({playlists.length + Number(supportsFavorites)})
            </button>
            <button
              type="button"
              data-focusable="true"
              className={tab === 'albums' ? 'btn-primary' : 'btn-secondary'}
              onClick={() => setTab('albums')}
            >
              Albums ({albums.length})
            </button>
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
              onClick={() =>
                onOpenCollection({
                  kind: 'liked',
                  id: 'liked',
                  title: favorites,
                  subtitle: likedCount > 0 ? `${likedCount} saved ${itemLabel}` : 'Your saved favorites',
                })
              }
            >
              <div
                className="media-card-art-wrap"
                style={{
                  background: 'linear-gradient(135deg, #7c3aed 0%, #10b981 100%)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Heart size={64} color="#fff" fill="currentColor" />
              </div>
              <div className="media-card-title">{favorites}</div>
              <div className="media-card-sub">
                {likedCount > 0 ? `${likedCount} saved ${itemLabel}` : 'Saved collection'}
              </div>
            </button>
          )}
          {!supportsFavorites && playlists.length === 0 && (
            <div className="empty-state">No playlists yet.</div>
          )}

          {playlists.map((pl) => (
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
      ) : albums.length === 0 ? (
        <div className="empty-state">No saved albums yet.</div>
      ) : (
        <div className="card-grid">
          {albums.map((album, idx) => (
            <MediaCard
              key={album.id}
              title={album.name}
              subtitle={(album.artists ?? []).map((a) => a.name).join(', ')}
              imageUrl={album.images[0]?.url}
              focusLeft={idx === 0 ? 'nav-library' : undefined}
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
      )}
    </div>
  );
}
