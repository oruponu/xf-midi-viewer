import { parseSmf } from '../smf/parser.ts';
import { songHeading, splitReading, stripExtension } from '../songHeading.ts';
import { extractXf } from '../xf/parser.ts';
import type { XfData } from '../xf/types.ts';

export interface SongInfo {
  fileName: string;
  title: string;
  titleReading?: string;
  performer?: string;
  performerReading?: string;
  vocalType?: string;
  year?: string;
  version?: number;
  size?: number;
}

// Bump when a change to the extraction gives different values for the same file.
export const SONG_INFO_VERSION = 1;

const SONG_INFO_KEYS = [
  'fileName',
  'title',
  'titleReading',
  'performer',
  'performerReading',
  'vocalType',
  'year',
  'version',
  'size',
] as const satisfies readonly (keyof SongInfo)[];

export function songInfoFromXf(xf: XfData, fileName: string, size: number): SongInfo {
  const heading = songHeading(xf, fileName);
  const header = xf.languageHeaders.find((h) => h.songName !== undefined);
  const rawPerformer = header?.performer ?? xf.commonHeader?.performer;
  const info: SongInfo = { fileName, title: heading.title, version: SONG_INFO_VERSION, size };
  const titleReading =
    header?.songName !== undefined ? splitReading(header.songName).reading : undefined;
  if (titleReading !== undefined) info.titleReading = titleReading;
  if (heading.performer !== undefined) info.performer = heading.performer;
  const performerReading =
    rawPerformer !== undefined ? splitReading(rawPerformer).reading : undefined;
  if (performerReading !== undefined) info.performerReading = performerReading;
  const vocalType = xf.commonHeader?.vocalType;
  if (vocalType !== undefined) info.vocalType = vocalType;
  const year = xf.commonHeader?.date?.match(/^\d{4}/)?.[0];
  if (year !== undefined) info.year = year;
  return info;
}

export function readSongInfo(buffer: ArrayBuffer, fileName: string): SongInfo {
  const size = buffer.byteLength;
  try {
    return songInfoFromXf(extractXf(parseSmf(buffer)), fileName, size);
  } catch {
    return { fileName, title: stripExtension(fileName), version: SONG_INFO_VERSION, size };
  }
}

export function isSongInfoOutdated(info: SongInfo): boolean {
  return (info.version ?? 1) < SONG_INFO_VERSION;
}

export function sameSongInfo(a: SongInfo, b: SongInfo): boolean {
  return SONG_INFO_KEYS.every((key) => a[key] === b[key]);
}
