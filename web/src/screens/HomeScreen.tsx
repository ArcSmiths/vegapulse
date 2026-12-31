import { Heart, Radio } from 'lucide-react';
import { isSpotify } from '../components/edition';
import {
  albumCard,
  albumRef,
  favoritesRef,
  labelsFor,
  playlistCard,
  playlistRef,
} from '../components/labels';
import { MediaCard } from '../components/MediaCard';
import { TrackRow } from '../components/TrackRow';
import {
  IS_APPSTORE_EDITION,
  type MusicProviderId,
  type ProviderTrack,
} from '../providers/types';
import type {
  CollectionRef,
  PlaybackState,
  SpotifyAlbum,
  SpotifyPlaylistSummary,
  SpotifyTrack,
  SpotifyUserProfile,
} from '../spotify/types';

export type HomeStatus = 'loading' | 'ready' | 'error';

interface HomeScreenProps {
  activeProvider: MusicProviderId | null;
  providerLabel: string;
  supportsFavorites: boolean;
  status: HomeStatus;
  user: SpotifyUserProfile | null;
  playlists: SpotifyPlaylistSummary[];
  albums: SpotifyAlbum[];
  recentTracks: ProviderTrack[];
  likedCount: number;
  playback: PlaybackState | null;
  localDeviceId: string | null;
  demoMode: boolean;
  onRetry: () => void;
  onManageSource: () => void;
  onTransferHere: () => void;
  onOpenCollection: (collection: CollectionRef) => void;
  onPlayTrack: (track: SpotifyTrack, list: SpotifyTrack[]) => void;
}

function greeting(name?: string | null) {
  const hour = new Date().getHours();
  const text = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  return name ? `${text}, ${name.split(' ')[0]}` : text;
}

export function HomeScreen({
  activeProvider,
  providerLabel,
  supportsFavorites,
  status,
  user,
  playlists,
  albums,
  recentTracks,
  likedCount,
  playback,
  localDeviceId,
  demoMode,
  onRetry,
  onManageSource,
  onTransferHere,
  onOpenCollection,
  onPlayTrack,
}: HomeScreenProps) {
  const labels = labelsFor(activeProvider);
  const radio = activeProvider === 'radio';
  const account = isSpotify(activeProvider);
  const device = playback?.device;
  const playsElsewhere =
    account && Boolean(localDeviceId) && Boolean(device?.id) && device?.id !== localDeviceId;
  const started = labels.spoken ? recentTracks.filter((track) => track.resumeMs) : [];
  const recent = labels.spoken ? recentTracks.filter((track) => !track.resumeMs) : recentTracks;
  const empty = !recentTracks.length && !playlists.length && !albums.length;
  const title = radio ? 'Live Radio' : activeProvider === 'podcasts' ? 'Podcasts' : greeting(user?.display_name);

  const rows = (heading: string, tracks: ProviderTrack[], first: boolean) =>
    tracks.length > 0 && (
      <section className="section-block">
        <h2 className="section-heading">{heading}</h2>
        <div className="track-list">
          {tracks.map((track, i) => (
            <TrackRow
              key={track.uri}
              track={track}
              index={i}
              playing={track.uri === playback?.track?.uri}
              focusLeft="nav-home"
              initialFocus={first && i === 0}
              onPlay={() => onPlayTrack(track, tracks)}
            />
          ))}
        </div>
      </section>
    );
  const albumShelf = albums.length > 0 && (
    <section className="section-block">
      <h2 className="section-heading">{labels.spoken ? labels.albums : 'Saved Albums'}</h2>
      <div className="card-grid">
        {albums.slice(0, 12).map((album, i) => (
          <MediaCard
            key={album.id}
            {...albumCard(album)}
            focusLeft={i === 0 ? 'nav-home' : undefined}
            onClick={() => onOpenCollection(albumRef(album))}
          />
        ))}
      </div>
    </section>
  );

  return (
    <div>
      <header className="screen-header">
        <h1 className="screen-title">{title}</h1>
        {demoMode && <span className="badge warn">Preview Mode</span>}
        {!IS_APPSTORE_EDITION && account && user?.product && (
          <span className={`badge ${user.product === 'premium' ? 'ok' : 'warn'}`}>
            {user.product === 'premium' ? 'Spotify Premium' : user.product}
          </span>
        )}
      </header>

      {playsElsewhere && device && (
        <div className="connect-banner">
          <div className="connect-banner-info">
            <Radio size={28} color="var(--accent)" />
            <div>
              <div className="connect-banner-title">Playing on {device.name}</div>
              <div className="connect-banner-sub">
                {playback?.track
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

      {status === 'error' && empty ? (
        <div className="empty-state" role="alert">
          <h2>{providerLabel} did not load</h2>
          <p>Check the connection, then try again.</p>
          <div className="button-row">
            <button
              type="button"
              data-focusable="true"
              data-focus-initial="true"
              data-focus-left="nav-home"
              className="btn-primary"
              onClick={onRetry}
            >
              Try again
            </button>
            <button type="button" data-focusable="true" className="btn-secondary" onClick={onManageSource}>
              Open Sources
            </button>
          </div>
        </div>
      ) : (
        <>
          {rows('Continue listening', started, true)}

          {(supportsFavorites || playlists.length > 0) && (
            <section className="hero-quick-grid">
              {supportsFavorites && (
                <button
                  type="button"
                  data-focusable="true"
                  data-focus-initial={!radio && started.length === 0}
                  data-focus-left="nav-home"
                  className="liked-hero"
                  onClick={() => onOpenCollection(favoritesRef(likedCount, labels))}
                >
                  <span className="liked-hero-icon">
                    <Heart size={32} fill="currentColor" />
                  </span>
                  <span className="quick-tile-text">
                    <span className="liked-hero-title">{labels.favorites}</span>
                    <span className="quick-tile-sub">
                      {likedCount > 0
                        ? `${likedCount} ${labels.items} ready to play`
                        : `Save ${labels.items} to find them here`}
                    </span>
                  </span>
                </button>
              )}
              {playlists.slice(0, 5).map((playlist, i) => (
                <button
                  key={playlist.id}
                  type="button"
                  data-focusable="true"
                  data-focus-initial={(!supportsFavorites && !started.length && i === 0) || undefined}
                  className="quick-tile"
                  onClick={() => onOpenCollection(playlistRef(playlist, labels))}
                >
                  {playlist.images[0]?.url ? (
                    <img src={playlist.images[0].url} alt="" className="quick-tile-art" />
                  ) : (
                    <span className="quick-tile-art media-card-placeholder" />
                  )}
                  <span className="quick-tile-text">
                    <span className="quick-tile-title">{playlist.name}</span>
                    <span className="quick-tile-sub">
                      {playlist.tracksTotal} {labels.items}
                    </span>
                  </span>
                </button>
              ))}
            </section>
          )}

          {empty && (
            <div className="empty-state" role="status">
              {status === 'loading'
                ? `Loading ${providerLabel}...`
                : `Nothing here yet. Use Search to find something on ${providerLabel}.`}
            </div>
          )}

          {labels.spoken ? (
            <>
              {albumShelf}
              {rows(labels.recent, recent.slice(0, 12), false)}
            </>
          ) : (
            <>
              {recent.length > 0 && (
                <section className="section-block">
                  <h2 className="section-heading">{labels.recent}</h2>
                  {radio ? (
                    <div className="station-grid">
                      {recent.map((track, i) => (
                        <button
                          key={track.id}
                          type="button"
                          data-focus-initial={i === 0}
                          data-focusable="true"
                          className="station-tile"
                          onClick={() => onPlayTrack(track, recent)}
                        >
                          <Radio size={30} />
                          <span className="station-name">{track.name}</span>
                          <span>
                            {track.artists[0]?.name} ·{' '}
                            {track.id.startsWith('soma-') ? 'SomaFM' : 'Custom'}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="card-grid">
                      {recent.slice(0, 6).map((track, i) => (
                        <MediaCard
                          key={`${track.id}-${i}`}
                          title={track.name}
                          subtitle={track.artists.map((a) => a.name).join(', ')}
                          imageUrl={track.album.images[0]?.url}
                          focusLeft={i === 0 ? 'nav-home' : undefined}
                          onClick={() => onPlayTrack(track, recent)}
                        />
                      ))}
                    </div>
                  )}
                </section>
              )}
              {playlists.length > 0 && (
                <section className="section-block">
                  <h2 className="section-heading">Your Playlists</h2>
                  <div className="card-grid">
                    {playlists.slice(0, 12).map((playlist, i) => (
                      <MediaCard
                        key={playlist.id}
                        {...playlistCard(playlist, labels)}
                        focusLeft={i === 0 ? 'nav-home' : undefined}
                        onClick={() => onOpenCollection(playlistRef(playlist, labels))}
                      />
                    ))}
                  </div>
                </section>
              )}
              {albumShelf}
            </>
          )}
        </>
      )}
    </div>
  );
}
