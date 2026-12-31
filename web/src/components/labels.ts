import type { MusicProviderId } from '../providers/types';
import type { CollectionRef, SpotifyAlbum, SpotifyPlaylistSummary } from '../spotify/types';

/** What a source calls its things. */
export interface SourceLabels {
  items: string;
  favorites: string;
  playlists: string;
  albums: string;
  recent: string;
  search: string;
  searchTitle: string;
  searchHint: string;
  /** Podcasts and audiobooks: rows show dates, lengths and saved positions. */
  spoken: boolean;
}

const MUSIC: SourceLabels = {
  items: 'tracks',
  favorites: 'Liked Songs',
  playlists: 'Playlists',
  albums: 'Albums',
  recent: 'Recently Played',
  search: 'Tracks',
  searchTitle: 'Find tracks, albums, and playlists',
  searchHint: 'Songs, albums, playlists...',
  spoken: false,
};
const LABELS: Partial<Record<MusicProviderId, SourceLabels>> = {
  jellyfin: { ...MUSIC, recent: 'Recently Added' },
  subsonic: { ...MUSIC, recent: 'Shuffle picks' },
  radio: {
    ...MUSIC,
    items: 'stations',
    favorites: 'Favorite Stations',
    recent: 'On air',
    search: 'Stations',
    searchTitle: 'Find a radio station',
    searchHint: 'Station name or genre...',
  },
  podcasts: {
    ...MUSIC,
    items: 'episodes',
    favorites: 'Saved Episodes',
    playlists: 'Saved',
    albums: 'Your shows',
    recent: 'Latest episodes',
    search: 'Episodes from your shows',
    searchTitle: 'Find a podcast',
    searchHint: 'Show name or topic...',
    spoken: true,
  },
  audiobookshelf: {
    ...MUSIC,
    items: 'titles',
    playlists: 'Libraries',
    albums: 'Books & Shows',
    recent: 'Latest episodes',
    search: 'Episodes',
    searchTitle: 'Find a book or podcast',
    searchHint: 'Title or author...',
    spoken: true,
  },
};
export const labelsFor = (id: MusicProviderId | null): SourceLabels =>
  (id && LABELS[id]) || MUSIC;

const names = (album: SpotifyAlbum) => (album.artists ?? []).map(({ name }) => name).join(', ');
export function albumCard(album: SpotifyAlbum) {
  return { title: album.name, subtitle: names(album), imageUrl: album.images[0]?.url };
}
export function albumRef(album: SpotifyAlbum): CollectionRef {
  return {
    kind: 'album',
    id: album.id,
    title: album.name,
    subtitle: names(album),
    uri: album.uri,
    imageUrl: album.images[0]?.url ?? null,
  };
}
export function playlistCard(playlist: SpotifyPlaylistSummary, { items }: SourceLabels) {
  return {
    title: playlist.name,
    subtitle: playlist.owner.display_name || `${playlist.tracksTotal} ${items}`,
    imageUrl: playlist.images[0]?.url,
  };
}
export function playlistRef(
  playlist: SpotifyPlaylistSummary,
  { items }: SourceLabels,
): CollectionRef {
  return {
    kind: 'playlist',
    id: playlist.id,
    title: playlist.name,
    subtitle: playlist.description || `${playlist.tracksTotal} ${items}`,
    uri: playlist.uri,
    imageUrl: playlist.images[0]?.url ?? null,
  };
}
export function favoritesRef(count: number, { favorites, items }: SourceLabels): CollectionRef {
  return {
    kind: 'liked',
    id: 'liked',
    title: favorites,
    subtitle: count > 0 ? `${count} saved ${items}` : 'Your saved favorites',
  };
}
