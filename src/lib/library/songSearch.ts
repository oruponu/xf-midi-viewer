import type { SongInfo } from './songInfo.ts';

const collator = new Intl.Collator('ja');

export function normalizeForSearch(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/\s+/g, '');
}

export function filterSongs(songs: readonly SongInfo[], query: string): SongInfo[] {
  const terms = query
    .normalize('NFKC')
    .split(/\s+/)
    .map(normalizeForSearch)
    .filter((term) => term !== '');
  if (terms.length === 0) return [...songs];
  return songs.filter((song) => {
    const fields = [
      song.title,
      song.titleReading,
      song.performer,
      song.performerReading,
      song.fileName,
    ]
      .filter((text) => text !== undefined)
      .map(normalizeForSearch);
    return terms.every((term) => fields.some((field) => field.includes(term)));
  });
}

export function sortSongs(songs: readonly SongInfo[]): SongInfo[] {
  return songs
    .map(toSortable)
    .sort(compareSortable)
    .map(({ song }) => song);
}

export function insertSong(sorted: readonly SongInfo[], song: SongInfo): SongInfo[] {
  const songs = sorted.filter((s) => s.fileName !== song.fileName);
  const inserted = toSortable(song);
  let lo = 0;
  let hi = songs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (compareSortable(toSortable(songs[mid]!), inserted) <= 0) lo = mid + 1;
    else hi = mid;
  }
  songs.splice(lo, 0, song);
  return songs;
}

interface SortableSong {
  song: SongInfo;
  key: string;
}

function toSortable(song: SongInfo): SortableSong {
  return { song, key: normalizeForSearch(song.titleReading ?? song.title) };
}

function compareSortable(a: SortableSong, b: SortableSong): number {
  return collator.compare(a.key, b.key) || collator.compare(a.song.fileName, b.song.fileName);
}
