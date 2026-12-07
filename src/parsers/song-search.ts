import type { SongSearchResult, UkuSong } from '../contracts';

/**
 * Step 0 stub — Track A will replace this with local fuzzy search + optional metadata adapter.
 */
export async function searchSongs(
  query: string,
  localSongs: UkuSong[]
): Promise<SongSearchResult[]> {
  const q = query.trim().toLowerCase();
  const matches = q
    ? localSongs.filter(
        (song) =>
          song.meta.title.toLowerCase().includes(q) ||
          song.meta.artist.toLowerCase().includes(q)
      )
    : localSongs;

  return matches.map((song) => ({
    id: song.id,
    title: song.meta.title,
    artist: song.meta.artist,
    source: 'local',
    song,
    bpm: song.meta.bpm,
    key: song.meta.key,
    difficulty: song.meta.difficulty,
  }));
}
