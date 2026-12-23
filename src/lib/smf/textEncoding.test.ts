import { describe, expect, test } from 'bun:test';
import { decodeText, detectTextEncoding } from './textEncoding.ts';

const u8 = (...values: number[]): Uint8Array => new Uint8Array(values);

const latin1 = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0));

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

describe('detectTextEncoding', () => {
  test.each([
    ['UTF-8', [utf8('かえ'), utf8('り')], 'utf-8'],
    ['Shift_JIS with kana', [u8(0x8b, 0x41), u8(0x82, 0xe8)], 'shift_jis'],
    [
      'Shift_JIS among breaks and empty texts',
      [u8(0x82, 0xa0), u8(), u8(0x0d), u8(0x0a)],
      'shift_jis',
    ],
    [
      'accented text that is also valid Shift_JIS',
      [latin1('más'), latin1('fiancée')],
      'iso-8859-1',
    ],
    ['kanji without kana', [u8(0x8a, 0x79)], 'iso-8859-1'],
    ['half-width katakana only', [u8(0xb1, 0xb2)], 'iso-8859-1'],
    ['a character split across texts', [u8(0x82, 0xa0), u8(0x82), u8(0xa2)], 'iso-8859-1'],
    ['bytes valid in both UTF-8 and Latin-1', [u8(0xc3, 0xa9)], 'utf-8'],
  ] as const)('detects %s', (_, texts, expected) => {
    expect(detectTextEncoding(texts)).toBe(expected);
  });
});

describe('decodeText', () => {
  test('decodes ASCII unchanged', () => {
    const text = latin1('Hello');
    expect(decodeText(text, detectTextEncoding([text]))).toBe('Hello');
  });
});
