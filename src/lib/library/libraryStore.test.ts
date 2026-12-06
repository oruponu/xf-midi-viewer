import { describe, expect, test } from 'bun:test';
import { isSongInfo } from './libraryStore.ts';

describe('isSongInfo', () => {
  test('accepts a song without a version or size', () => {
    expect(isSongInfo({ fileName: 'a.mid', title: 'a' })).toBe(true);
  });

  test('accepts a numeric version and size', () => {
    expect(isSongInfo({ fileName: 'a.mid', title: 'a', version: 1, size: 26 })).toBe(true);
  });

  test('rejects a non-numeric version or size', () => {
    expect(isSongInfo({ fileName: 'a.mid', title: 'a', version: '1' })).toBe(false);
    expect(isSongInfo({ fileName: 'a.mid', title: 'a', size: '26' })).toBe(false);
  });
});
