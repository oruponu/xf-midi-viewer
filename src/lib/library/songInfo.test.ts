import { describe, expect, test } from 'bun:test';
import { isSongInfoOutdated, readSongInfo, sameSongInfo, songInfoFromXf } from './songInfo.ts';
import type { XfData, XfInfoHeaderCommon, XfInfoHeaderLanguageSpecific } from '../xf/types.ts';

const makeXf = (
  languageHeaders: Omit<XfInfoHeaderLanguageSpecific, 'kind'>[] = [],
  commonHeader: Omit<XfInfoHeaderCommon, 'kind'> | null = null,
): XfData => ({
  version: null,
  commonHeader: commonHeader && { kind: 'common', ...commonHeader },
  languageHeaders: languageHeaders.map((h) => ({ kind: 'languageSpecific', ...h })),
  karaoke: { header: null, events: [] },
  style: { events: [] },
});

function smfBytes(): ArrayBuffer {
  return new Uint8Array([
    0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 4,
    0x00, 0xff, 0x2f, 0x00,
  ]).buffer;
}

function brokenBytes(): ArrayBuffer {
  return new Uint8Array([1, 2, 3]).buffer;
}

describe('songInfoFromXf', () => {
  test('takes the title, performer and their readings from the language header', () => {
    const xf = makeXf(
      [
        {
          language: 'JP',
          songName: '帰り道の歌(かえりみちのうた)',
          performer: '山田太郎(やまだたろう)',
        },
      ],
      { date: '2018/04/10', vocalType: 'm1', performer: 'Taro Yamada' },
    );

    expect(songInfoFromXf(xf, '帰り道の歌.mid', 4096)).toEqual({
      fileName: '帰り道の歌.mid',
      title: '帰り道の歌',
      titleReading: 'かえりみちのうた',
      performer: '山田太郎',
      performerReading: 'やまだたろう',
      vocalType: 'm1',
      year: '2018',
      version: 1,
      size: 4096,
    });
  });

  test('falls back to the file name without XF info', () => {
    expect(songInfoFromXf(makeXf(), 'Etude.MID', 4096)).toEqual({
      fileName: 'Etude.MID',
      title: 'Etude',
      version: 1,
      size: 4096,
    });
  });
});

describe('readSongInfo', () => {
  test('reads an SMF without XF info', () => {
    expect(readSongInfo(smfBytes(), 'a.mid')).toEqual({
      fileName: 'a.mid',
      title: 'a',
      version: 1,
      size: 26,
    });
  });

  test('falls back to the file name for a broken file', () => {
    expect(readSongInfo(brokenBytes(), 'x.mid')).toEqual({
      fileName: 'x.mid',
      title: 'x',
      version: 1,
      size: 3,
    });
  });
});

describe('isSongInfoOutdated', () => {
  test('treats a song without a version as the first version', () => {
    expect(isSongInfoOutdated({ fileName: 'a.mid', title: 'a' })).toBe(false);
  });

  test('detects an older version', () => {
    expect(isSongInfoOutdated({ fileName: 'a.mid', title: 'a', version: 0 })).toBe(true);
  });
});

describe('sameSongInfo', () => {
  const base = { fileName: 'a.mid', title: 'a', version: 1, size: 26 };

  test('matches equal infos', () => {
    expect(sameSongInfo(base, { ...base })).toBe(true);
  });

  test('differs by size or a missing reading', () => {
    expect(sameSongInfo(base, { ...base, size: 27 })).toBe(false);
    expect(sameSongInfo(base, { ...base, titleReading: 'えー' })).toBe(false);
  });
});
