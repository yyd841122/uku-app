import type { SongSearchResult, UkuSong } from '../contracts';

interface ItunesTrackItem {
  readonly trackId?: number;
  readonly trackName?: string;
  readonly artistName?: string;
}

interface ItunesSearchResponse {
  readonly results?: readonly ItunesTrackItem[];
}

function scoreLocalSong(song: UkuSong, tokens: readonly string[]): number {
  if (tokens.length === 0) return 1;

  const title = song.meta.title.toLowerCase();
  const artist = song.meta.artist.toLowerCase();
  const key = song.meta.key.toLowerCase();
  const tags = (song.meta.tags ?? []).join(' ').toLowerCase();
  const playStyle = song.meta.playStyle ?? 'strum';
  const styleKeywords =
    playStyle === 'fingerstyle'
      ? ['指弹', 'fingerstyle']
      : ['弹唱', 'strum'];

  let score = 0;
  for (const tok of tokens) {
    if (title.includes(tok)) {
      score += title.startsWith(tok) ? 10 : 6;
    } else if (artist.includes(tok)) {
      score += 4;
    } else if (tags.includes(tok)) {
      score += 3;
    } else if (styleKeywords.some((kw) => kw.includes(tok) || tok.includes(kw))) {
      score += 3;
    } else if (key === tok) {
      score += 2;
    } else {
      return 0; // Require all query tokens to match somewhere
    }
  }
  return score;
}

function buildStarterChordProTemplate(title: string, artist: string): string {
  return [
    `{title: ${title}}`,
    `{artist: ${artist}}`,
    `{tempo: 100}`,
    `{key: C}`,
    ``,
    `{sov: Verse 1}`,
    `[C]第一句歌词 [G]旋律轻轻响起`,
    `[Am]跟上节拍 [F]放松扫弦练习`,
    `{eov}`,
    ``,
    `{soc: Chorus}`,
    `[C]副歌段落 [G]和弦清晰切换`,
    `[Am]保持稳定节奏 [F]完成弹唱闭环`,
    `{eoc}`,
  ].join('\n');
}

async function fetchRemoteMetadata(
  query: string,
  timeoutMs = 2500
): Promise<SongSearchResult[]> {
  if (typeof fetch !== 'function' || query.trim().length < 2) {
    return [];
  }

  const controller =
    typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => controller.abort(), timeoutMs)
    : null;

  try {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(
      query.trim()
    )}&entity=song&limit=5`;
    const res = await fetch(url, {
      method: 'GET',
      signal: controller?.signal,
    });
    if (!res.ok) return [];

    const data = (await res.json()) as ItunesSearchResponse;
    const items = data.results ?? [];
    const results: SongSearchResult[] = [];

    for (const item of items) {
      if (!item.trackName || !item.artistName) continue;
      results.push({
        id: `remote-itunes-${item.trackId ?? `${item.trackName}-${item.artistName}`}`,
        title: item.trackName,
        artist: item.artistName,
        source: 'remote',
        bpm: 100,
        key: 'C',
        difficulty: 'beginner',
        previewChordPro: buildStarterChordProTemplate(
          item.trackName,
          item.artistName
        ),
      });
    }
    return results;
  } catch {
    // Graceful offline / CORS / timeout fallback: never throw
    return [];
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

export interface SearchSongsOptions {
  readonly includeRemote?: boolean;
  readonly remoteTimeoutMs?: number;
}

/**
 * Search local `UkuSong` library with fuzzy token scoring, plus optional
 * iTunes Search API metadata lookup with graceful offline fallback.
 */
export async function searchSongs(
  query: string,
  localSongs: UkuSong[],
  options?: SearchSongsOptions
): Promise<SongSearchResult[]> {
  const normalized = query.trim().toLowerCase();
  const tokens = normalized ? normalized.split(/\s+/).filter(Boolean) : [];

  const localScored = localSongs
    .map((song) => ({ song, score: scoreLocalSong(song, tokens) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);

  const localResults: SongSearchResult[] = localScored.map(({ song }) => ({
    id: song.id,
    title: song.meta.title,
    artist: song.meta.artist,
    source: 'local',
    song,
    bpm: song.meta.bpm,
    key: song.meta.key,
    difficulty: song.meta.difficulty,
  }));

  const shouldFetchRemote =
    options?.includeRemote === true ||
    (options?.includeRemote !== false &&
      tokens.length > 0 &&
      localResults.length === 0);

  if (!shouldFetchRemote) {
    return localResults;
  }

  const remoteResults = await fetchRemoteMetadata(
    query,
    options?.remoteTimeoutMs ?? 2500
  );

  // Deduplicate remote items that already exist locally by title+artist
  const localKeys = new Set(
    localResults.map((r) => `${r.title.toLowerCase()}::${r.artist.toLowerCase()}`)
  );
  const filteredRemote = remoteResults.filter(
    (r) => !localKeys.has(`${r.title.toLowerCase()}::${r.artist.toLowerCase()}`)
  );

  return [...localResults, ...filteredRemote];
}
