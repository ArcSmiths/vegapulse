import type { MusicProviderId } from '../providers/types';
import { Heart, Radio } from 'lucide-react';
import { MediaCard } from '../components/MediaCard';
import type {
  CollectionRef,
  PlaybackState,
  SpotifyAlbum,
  SpotifyPlaylistSummary,
  SpotifyTrack,
  SpotifyUserProfile,
} from '../spotify/types';

interface HomeScreenProps {
  activeProvider: MusicProviderId | null;
  providerLabel: string;
  supportsFavorites: boolean;
  user: SpotifyUserProfile | null;
  playlists: SpotifyPlaylistSummary[];
  albums: SpotifyAlbum[];
  recentTracks: SpotifyTrack[];
  likedCount: number;
  playback: PlaybackState | null;
  localDeviceId: string | null;
  demoMode: boolean;
  onTransferHere: () => void;
  onOpenCollection: (collection: CollectionRef) => void;
  onPlayTrack: (track: SpotifyTrack, list: SpotifyTrack[]) => void;
}

export function HomeScreen({
  activeProvider,
  providerLabel,
  supportsFavorites,
  user,
  playlists,
  albums,
  recentTracks,
  likedCount,
  playback,
  localDeviceId,
  demoMode,
  onTransferHere,
  onOpenCollection,
  onPlayTrack,
}: HomeScreenProps) {
  const showTransferBanner =
    Boolean(playback?.device?.id) &&
    Boolean(localDeviceId) &&
    playback?.device?.id !== localDeviceId &&
    activeProvider === 'spotify';

  const greetingName = user?.display_name ? user.display_name.split(' ')[0] : null;
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';

  const radio = activeProvider === 'radio';
  const favorites = radio ? 'Favorite Stations' : 'Liked Songs';
  const itemLabel = radio ? 'stations' : 'tracks';
  return (
    <div>
      <header className="screen-header">
        <div>
          <div className="screen-eyebrow">
            {radio
              ? 'VegaPulse'
              : demoMode
                ? 'Preview Mode'
                : activeProvider === 'spotify'
                  ? 'Spotify Connect'
                  : providerLabel}
          </div>
          <h1 className="screen-title">
            {radio ? 'Live Radio' : greetingName ? `${greeting}, ${greetingName}` : greeting}
          </h1>
        </div>
        {activeProvider === 'spotify' && user?.product && (
          <span className={`badge ${user.product === 'premium' ? 'ok' : 'warn'}`}>
            {user.product === 'premium' ? 'Spotify Premium' : user.product}
          </span>
        )}
      </header>

      {showTransferBanner && playback?.device && (
        <div className="connect-banner">
          <div className="connect-banner-info">
            <Radio size={28} color="var(--accent)" />
            <div>
              <div className="connect-banner-title">Playing on {playback.device.name}</div>
              <div className="connect-banner-sub">
                {playback.track
                  ? `${playback.track.name} by ${playback.track.artists.map((a) => a.name).join(', ')}`
                  : 'Move audio playback to this TV.'}
              </div>
            </div>
          </div>
          <button type="button" data-focusable="true" className="btn-primary" onClick={onTransferHere}>
            Transfer to this TV
          </button>
        </div>
      )}

      {(supportsFavorites || playlists.length > 0) && (
        <section className="hero-quick-grid">
          {supportsFavorites && (
            <button
              type="button"
              data-focusable="true"
              data-focus-initial={!radio}
              data-focus-left="nav-home"
              className="liked-hero"
              onClick={() =>
                onOpenCollection({
                  kind: 'liked',
                  id: 'liked',
                  title: favorites,
                  subtitle: likedCount > 0 ? `${likedCount} saved ${itemLabel}` : 'Your saved library',
                })
              }
            >
              <div className="liked-hero-icon">
                <Heart size={32} fill="currentColor" />
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 24, fontWeight: 800 }}>{favorites}</div>
                <div style={{ fontSize: 15, color: 'rgba(255,255,255,0.75)', marginTop: 4 }}>
                  {likedCount > 0 ? `${likedCount} ${itemLabel} ready to play` : 'Play your saved favorites'}
                </div>
              </div>
            </button>
          )}

          {playlists.slice(0, 5).map((pl) => (
            <button
              key={pl.id}
              type="button"
              data-focusable="true"
              className="quick-tile"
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
            >
              {pl.images[0]?.url ? (
                <img src={pl.images[0].url} alt="" className="quick-tile-art" />
              ) : (
                <div className="quick-tile-art media-card-placeholder" />
              )}
              <div style={{ minWidth: 0 }}>
                <div className="quick-tile-title">{pl.name}</div>
                <div className="quick-tile-sub">{pl.tracksTotal} tracks</div>
              </div>
            </button>
          ))}
        </section>
      )}
      {!supportsFavorites && !recentTracks.length && !playlists.length && !albums.length && (
        <div className="empty-state">Search {providerLabel} for music to play.</div>
      )}

      {recentTracks.length > 0 && (
        <section className="section-block">
          <h2 className="section-heading">
            {radio ? 'On air' : activeProvider === 'jellyfin' ? 'Recently Added'
              : activeProvider === 'subsonic' ? 'Shuffle picks' : 'Recently Played'}
          </h2>
          <div className={radio ? 'station-grid' : 'card-grid'}>
            {(radio ? recentTracks : recentTracks.slice(0, 6)).map((track, idx) =>
              radio ? (
                <button
                  key={track.id}
                  data-focus-initial={idx === 0}
                  data-focusable="true"
                  className="station-tile"
                  onClick={() => onPlayTrack(track, recentTracks)}
                >
                  <Radio size={30} />
                  <span className="station-name">{track.name}</span>
                  <span>
                    {track.artists[0]?.name} · {track.id.startsWith('soma-') ? 'SomaFM' : 'Custom'}
                  </span>
                </button>
              ) : (
                <MediaCard
                  key={`${track.id}-${idx}`}
                  title={track.name}
                  subtitle={track.artists.map((a) => a.name).join(', ')}
                  imageUrl={track.album.images[0]?.url}
                  focusLeft={idx === 0 ? 'nav-home' : undefined}
                  onClick={() => onPlayTrack(track, recentTracks)}
                />
              ),
            )}
          </div>
        </section>
      )}

      {playlists.length > 0 && (
        <section className="section-block">
          <h2 className="section-heading">Your Playlists</h2>
          <div className="card-grid">
            {playlists.slice(0, 12).map((pl, idx) => (
              <MediaCard
                key={pl.id}
                title={pl.name}
                subtitle={pl.owner.display_name || `${pl.tracksTotal} tracks`}
                imageUrl={pl.images[0]?.url}
                focusLeft={idx === 0 ? 'nav-home' : undefined}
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

      {albums.length > 0 && (
        <section className="section-block">
          <h2 className="section-heading">Saved Albums</h2>
          <div className="card-grid">
            {albums.slice(0, 12).map((album) => (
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
    </div>
  );
}
