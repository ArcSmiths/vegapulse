import { ArrowLeft, Disc3, Heart, Play, Shuffle } from 'lucide-react';
import type { CollectionRef, SpotifyTrack } from '../spotify/types';
import { formatDuration } from '../utils/ambientColor';

interface CollectionDetailScreenProps {
  collection: CollectionRef;
  tracks: SpotifyTrack[];
  loading: boolean;
  currentTrackId: string | null;
  onBack: () => void;
  onPlayTrack: (track: SpotifyTrack, index: number, list: SpotifyTrack[]) => void;
  onPlayAll: (shuffle: boolean) => void;
}

export function CollectionDetailScreen({
  collection,
  tracks,
  loading,
  currentTrackId,
  onBack,
  onPlayTrack,
  onPlayAll,
}: CollectionDetailScreenProps) {
  return (
    <div>
      <button
        type="button"
        data-focusable="true"
        data-focus-left="nav-library"
        className="btn-ghost"
        style={{ marginBottom: 22 }}
        onClick={onBack}
      >
        <ArrowLeft size={18} />
        Back
      </button>

      <div className="detail-hero">
        {collection.kind === 'liked' ? (
          <div className="detail-art" style={{ background: 'linear-gradient(135deg, #6d28d9 0%, #10b981 100%)' }}>
            <Heart size={86} color="#fff" fill="currentColor" />
          </div>
        ) : collection.imageUrl ? (
          <img src={collection.imageUrl} alt="" className="detail-art" />
        ) : (
          <div className="detail-art">
            <Disc3 size={78} color="rgba(255,255,255,0.55)" />
          </div>
        )}

        <div style={{ minWidth: 0 }}>
          <div className="screen-eyebrow">{collection.kind}</div>
          <h1 className="screen-title">{collection.title}</h1>
          {collection.subtitle && <p className="screen-subtitle">{collection.subtitle}</p>}
          <p className="screen-subtitle" style={{ fontSize: 15, color: 'var(--text-muted)' }}>
            {loading ? 'Loading tracks...' : `${tracks.length} tracks`}
          </p>

          <div className="detail-actions">
            <button
              type="button"
              data-focusable="true"
              data-focus-initial="true"
              data-focus-left="nav-library"
              className="btn-primary"
              disabled={tracks.length === 0}
              onClick={() => onPlayAll(false)}
            >
              <Play size={20} fill="currentColor" />
              Play
            </button>
            <button
              type="button"
              data-focusable="true"
              className="btn-secondary"
              disabled={tracks.length === 0}
              onClick={() => onPlayAll(true)}
            >
              <Shuffle size={19} />
              Shuffle
            </button>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="empty-state">Loading tracks from Spotify...</div>
      ) : tracks.length === 0 ? (
        <div className="empty-state">No playable tracks found in this collection.</div>
      ) : (
        <div className="track-list">
          {tracks.map((track, idx) => {
            const isPlaying = track.id === currentTrackId;
            return (
              <button
                key={`${track.id}-${idx}`}
                type="button"
                data-focusable="true"
                data-focus-left="nav-library"
                className={`track-row ${isPlaying ? 'playing' : ''}`}
                onClick={() => onPlayTrack(track, idx, tracks)}
              >
                <div className="track-index">{idx + 1}</div>
                {track.album.images[0]?.url ? (
                  <img src={track.album.images[0].url} alt="" className="track-art" />
                ) : (
                  <div className="track-art media-card-placeholder" />
                )}
                <div className="track-meta">
                  <div className="track-title" style={isPlaying ? { color: 'var(--accent)' } : undefined}>
                    {track.name}
                  </div>
                  <div className="track-artist">{track.artists.map((a) => a.name).join(', ')}</div>
                </div>
                <div className="track-album">{track.album.name}</div>
                <div className="track-duration">{formatDuration(track.duration_ms)}</div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
