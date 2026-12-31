import type { TrackLyrics } from '../spotify/lyrics';
import type {
  PlaybackState,
  SpotifyAlbum,
  SpotifyDevice,
  SpotifyPlaylistSummary,
  SpotifyTrack,
  SpotifyUserProfile,
} from '../spotify/types';

function makeArtDataUrl(bg1: string, bg2: string, accent: string, label: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600">
    <defs>
      <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${bg1}"/>
        <stop offset="100%" stop-color="${bg2}"/>
      </linearGradient>
      <radialGradient id="r" cx="72%" cy="28%" r="55%">
        <stop offset="0%" stop-color="${accent}" stop-opacity="0.72"/>
        <stop offset="100%" stop-color="${accent}" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <rect width="600" height="600" fill="url(#g)"/>
    <rect width="600" height="600" fill="url(#r)"/>
    <circle cx="300" cy="300" r="165" fill="none" stroke="rgba(255,255,255,0.14)" stroke-width="2"/>
    <circle cx="300" cy="300" r="110" fill="rgba(0,0,0,0.22)" stroke="rgba(255,255,255,0.2)" stroke-width="1.5"/>
    <text x="52" y="532" fill="rgba(255,255,255,0.88)" font-family="system-ui, -apple-system, sans-serif" font-size="44" font-weight="700" letter-spacing="-1">${label}</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export const DEMO_USER: SpotifyUserProfile = {
  id: 'demo_user',
  display_name: 'Alex (Preview)',
  email: 'preview@local.tv',
  product: 'premium',
  country: 'US',
};

const ART_MIDNIGHT = makeArtDataUrl('#0d1f2d', '#091118', '#3dd6a7', 'MIDNIGHT');
const ART_DESERT = makeArtDataUrl('#2c1410', '#120a0d', '#f59e0b', 'SOLSTICE');
const ART_COBALT = makeArtDataUrl('#111c3d', '#090c18', '#60a5fa', 'NIGHTLINE');
const ART_VERDANT = makeArtDataUrl('#0e2a1b', '#08120c', '#1ed760', 'GREENROOM');
const ART_CRIMSON = makeArtDataUrl('#2f1024', '#0e0911', '#f43f5e', 'ANALOG');
const ART_SLATE = makeArtDataUrl('#1c2530', '#0a0e13', '#a78bfa', 'DRIFT');

export const DEMO_ALBUMS: SpotifyAlbum[] = [
  {
    id: 'alb_1',
    name: 'Midnight Cinema',
    uri: 'spotify:album:demo1',
    images: [{ url: ART_MIDNIGHT, width: 600, height: 600 }],
    artists: [{ id: 'art_1', name: 'Kairo', uri: 'spotify:artist:1' }],
    release_date: '2026-04-12',
    total_tracks: 10,
  },
  {
    id: 'alb_2',
    name: 'Solstice Echoes',
    uri: 'spotify:album:demo2',
    images: [{ url: ART_DESERT, width: 600, height: 600 }],
    artists: [{ id: 'art_2', name: 'Vera Lane', uri: 'spotify:artist:2' }],
    release_date: '2025-11-08',
    total_tracks: 9,
  },
  {
    id: 'alb_3',
    name: 'Nightline Express',
    uri: 'spotify:album:demo3',
    images: [{ url: ART_COBALT, width: 600, height: 600 }],
    artists: [{ id: 'art_3', name: 'Devon Park', uri: 'spotify:artist:3' }],
    release_date: '2026-01-22',
    total_tracks: 12,
  },
  {
    id: 'alb_4',
    name: 'Analog Tape Vol. 3',
    uri: 'spotify:album:demo4',
    images: [{ url: ART_CRIMSON, width: 600, height: 600 }],
    artists: [{ id: 'art_4', name: 'Mono Club', uri: 'spotify:artist:4' }],
    release_date: '2026-06-03',
    total_tracks: 8,
  },
];

export const DEMO_TRACKS: SpotifyTrack[] = [
  {
    id: 'trk_1',
    uri: 'spotify:track:demo1',
    name: 'Late Frame (4K Mix)',
    duration_ms: 234000,
    artists: [{ id: 'art_1', name: 'Kairo', uri: 'spotify:artist:1' }],
    album: DEMO_ALBUMS[0],
  },
  {
    id: 'trk_2',
    uri: 'spotify:track:demo2',
    name: 'Amber Highway',
    duration_ms: 198000,
    artists: [{ id: 'art_2', name: 'Vera Lane', uri: 'spotify:artist:2' }],
    album: DEMO_ALBUMS[1],
  },
  {
    id: 'trk_3',
    uri: 'spotify:track:demo3',
    name: 'Blue Hour Radio',
    duration_ms: 251000,
    artists: [{ id: 'art_3', name: 'Devon Park', uri: 'spotify:artist:3' }],
    album: DEMO_ALBUMS[2],
  },
  {
    id: 'trk_4',
    uri: 'spotify:track:demo4',
    name: 'Quiet Static',
    duration_ms: 212000,
    artists: [{ id: 'art_4', name: 'Mono Club', uri: 'spotify:artist:4' }],
    album: DEMO_ALBUMS[3],
  },
  {
    id: 'trk_5',
    uri: 'spotify:track:demo5',
    name: 'Subwoofer Rain',
    duration_ms: 276000,
    artists: [{ id: 'art_1', name: 'Kairo', uri: 'spotify:artist:1' }],
    album: DEMO_ALBUMS[0],
  },
  {
    id: 'trk_6',
    uri: 'spotify:track:demo6',
    name: 'Glass Skyline',
    duration_ms: 189000,
    artists: [{ id: 'art_2', name: 'Vera Lane', uri: 'spotify:artist:2' }],
    album: DEMO_ALBUMS[1],
  },
];

export const DEMO_PLAYLISTS: SpotifyPlaylistSummary[] = [
  {
    id: 'pl_1',
    name: 'Living Room After Hours',
    description: 'Warm sub-bass and low-lit instrumentals for the 65-inch Mini-LED.',
    uri: 'spotify:playlist:demo1',
    images: [{ url: ART_VERDANT, width: 600, height: 600 }],
    owner: { display_name: 'Alex' },
    tracksTotal: 42,
  },
  {
    id: 'pl_2',
    name: 'Late Drive Instrumentals',
    description: 'Analog synth grooves and midnight highway pacing.',
    uri: 'spotify:playlist:demo2',
    images: [{ url: ART_MIDNIGHT, width: 600, height: 600 }],
    owner: { display_name: 'Alex' },
    tracksTotal: 28,
  },
  {
    id: 'pl_3',
    name: 'Focus Architecture',
    description: 'Deep ambient layers for clean coding sessions.',
    uri: 'spotify:playlist:demo3',
    images: [{ url: ART_COBALT, width: 600, height: 600 }],
    owner: { display_name: 'Alex' },
    tracksTotal: 35,
  },
  {
    id: 'pl_4',
    name: 'Weekend Hosting',
    description: 'Upbeat vinyl edits and familiar openers.',
    uri: 'spotify:playlist:demo4',
    images: [{ url: ART_DESERT, width: 600, height: 600 }],
    owner: { display_name: 'Alex' },
    tracksTotal: 64,
  },
  {
    id: 'pl_5',
    name: 'Crate Digging 90s',
    description: 'Dusty breaks and horn loops.',
    uri: 'spotify:playlist:demo5',
    images: [{ url: ART_CRIMSON, width: 600, height: 600 }],
    owner: { display_name: 'Alex' },
    tracksTotal: 51,
  },
  {
    id: 'pl_6',
    name: 'Rainy Studio Drift',
    description: 'Soft Rhodes chords and tape hiss.',
    uri: 'spotify:playlist:demo6',
    images: [{ url: ART_SLATE, width: 600, height: 600 }],
    owner: { display_name: 'Alex' },
    tracksTotal: 19,
  },
];

export const DEMO_DEVICES: SpotifyDevice[] = [
  {
    id: 'demo_tv',
    name: 'Fire TV Stick 4K',
    type: 'TV',
    is_active: true,
    volume_percent: 100,
  },
  {
    id: 'demo_phone',
    name: "Alex's iPhone",
    type: 'Smartphone',
    is_active: false,
    volume_percent: 72,
  },
  {
    id: 'demo_mac',
    name: 'MacBook Pro',
    type: 'Computer',
    is_active: false,
    volume_percent: 58,
  },
];

export const DEMO_PLAYBACK: PlaybackState = {
  isPlaying: true,
  progressMs: 74000,
  durationMs: DEMO_TRACKS[0].duration_ms,
  shuffleState: false,
  repeatState: 'context',
  track: DEMO_TRACKS[0],
  device: DEMO_DEVICES[0],
  contextUri: DEMO_PLAYLISTS[0].uri,
  updatedAt: Date.now(),
};

export const DEMO_LYRICS: Record<string, TrackLyrics> = {
  trk_1: {
    instrumental: false,
    source: 'demo',
    plain: null,
    synced: [
      { timeMs: 0, text: 'Warm glow across the quiet wall' },
      { timeMs: 14_000, text: 'Low light fading through the late-night hall' },
      { timeMs: 32_000, text: 'Basslines drifting slow across the floor' },
      { timeMs: 52_000, text: 'Shadows moving softly by the door' },
      { timeMs: 70_000, text: 'Holding on to midnight in the amber haze' },
      { timeMs: 86_000, text: 'Let the needle spin through every quiet phase' },
      { timeMs: 106_000, text: 'Signal locked and steady through the evening rain' },
      { timeMs: 128_000, text: 'Every room turns silver with the slow refrain' },
      { timeMs: 152_000, text: 'Neon humming softly from the avenue' },
      { timeMs: 178_000, text: 'Every echo landing right back here with you' },
      { timeMs: 204_000, text: 'Let the city sleep beneath the velvet sky' },
    ],
  },
};
