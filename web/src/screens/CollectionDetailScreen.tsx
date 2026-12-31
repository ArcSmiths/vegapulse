import { ArrowLeft, Check, Disc3, Heart, Play, Plus, Shuffle } from 'lucide-react';
import { labelsFor } from '../components/labels';
import { TrackRow } from '../components/TrackRow';
import type { MusicProviderId } from '../providers/types';
import type { CollectionRef, SpotifyTrack } from '../spotify/types';

interface CollectionDetailScreenProps {
  activeProvider: MusicProviderId | null;
  collection: CollectionRef;
  tracks: SpotifyTrack[];
  loading: boolean;
  currentTrackId: string | null;
  /** Null unless this is a podcast. */
  subscribed: boolean | null;
  onToggleSubscription: () => void;
  onBack: () => void;
  onPlayTrack: (track: SpotifyTrack, list: SpotifyTrack[]) => void;
  onPlayAll: (shuffle: boolean) => void;
}

export function CollectionDetailScreen({
  activeProvider,
  collection,
  tracks,
  loading,
  currentTrackId,
  subscribed,
  onToggleSubscription,
  onBack,
  onPlayTrack,
  onPlayAll,
}: CollectionDetailScreenProps) {
  const { spoken, items } = labelsFor(activeProvider);
  const hasTracks = tracks.length > 0;
  const isBook = collection.kind === 'album' && tracks.some((track) => 'chapters' in track);
  const noun = activeProvider !== 'audiobookshelf' ? items : isBook ? 'chapters' : 'items';
  /** A started book opens with a row that resumes it, which carries the id of the book itself. */
  const count = tracks.filter(({ id }) => id !== collection.id).length;
  return (
    <div>
      <button
        type="button"
        data-focusable="true"
        data-focus-left="nav-library"
        className="btn-ghost detail-back"
        onClick={onBack}
      >
        <ArrowLeft size={18} />
        Back
      </button>

      <div className="detail-hero">
        {collection.kind === 'liked' ? (
          <div className="detail-art favorites-art">
            <Heart size={86} color="#fff" fill="currentColor" />
          </div>
        ) : collection.imageUrl ? (
          <img src={collection.imageUrl} alt="" className="detail-art" />
        ) : (
          <div className="detail-art">
            <Disc3 size={78} color="rgba(255,255,255,0.55)" />
          </div>
        )}

        <div className="detail-text">
          <h1 className="screen-title">{collection.title}</h1>
          {collection.subtitle && <p className="screen-subtitle">{collection.subtitle}</p>}
          <p className="detail-count" role="status">
            {loading ? 'Loading...' : `${count} ${count === 1 ? noun.replace(/s$/, '') : noun}`}
          </p>

          <div className="detail-actions">
            <button
              type="button"
              data-focusable="true"
              data-focus-initial={hasTracks || undefined}
              data-focus-left="nav-library"
              className="btn-primary"
              disabled={!hasTracks}
              onClick={() => onPlayAll(false)}
            >
              <Play size={20} fill="currentColor" />
              Play
            </button>
            {!spoken && (
              <button
                type="button"
                data-focusable="true"
                className="btn-secondary"
                disabled={!hasTracks}
                onClick={() => onPlayAll(true)}
              >
                <Shuffle size={19} />
                Shuffle
              </button>
            )}
            {subscribed !== null && (
              <button
                type="button"
                data-focusable="true"
                className="btn-secondary"
                aria-pressed={subscribed}
                onClick={onToggleSubscription}
              >
                {subscribed ? <Check size={19} /> : <Plus size={19} />}
                {subscribed ? 'Unsubscribe' : 'Subscribe'}
              </button>
            )}
          </div>
        </div>
      </div>

      {!loading && !hasTracks ? (
        <div className="empty-state">Nothing to play in this collection.</div>
      ) : (
        <div className="track-list">
          {tracks.map((track, i) => (
            <TrackRow
              key={`${track.uri}-${i}`}
              track={track}
              index={i}
              playing={track.id === currentTrackId}
              focusLeft="nav-library"
              onPlay={() => onPlayTrack(track, tracks)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
