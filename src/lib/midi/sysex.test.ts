import { describe, expect, test } from 'bun:test';
import { isResetSysex, isXgSystemReset } from './sysex.ts';

const GM_SYSTEM_ON = [0xf0, 0x7e, 0x7f, 0x09, 0x01, 0xf7];
const GM_SYSTEM_OFF = [0xf0, 0x7e, 0x7f, 0x09, 0x02, 0xf7];
const GM2_SYSTEM_ON = [0xf0, 0x7e, 0x7f, 0x09, 0x03, 0xf7];
const XG_SYSTEM_ON = [0xf0, 0x43, 0x10, 0x4c, 0x00, 0x00, 0x7e, 0x00, 0xf7];
const XG_ALL_PARAMETER_RESET = [0xf0, 0x43, 0x10, 0x4c, 0x00, 0x00, 0x7f, 0x00, 0xf7];
const GS_RESET = [0xf0, 0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x7f, 0x00, 0x41, 0xf7];
const GS_SYSTEM_MODE_SET = [0xf0, 0x41, 0x10, 0x42, 0x12, 0x00, 0x00, 0x7f, 0x00, 0x01, 0xf7];
const XG_PART_MODE = [0xf0, 0x43, 0x10, 0x4c, 0x08, 0x09, 0x07, 0x02, 0xf7];
const XG_MASTER_VOLUME = [0xf0, 0x43, 0x10, 0x4c, 0x00, 0x00, 0x04, 0x7f, 0xf7];
const UNIVERSAL_MASTER_VOLUME = [0xf0, 0x7f, 0x7f, 0x04, 0x01, 0x00, 0x7f, 0xf7];

const RESET_SYSEX: [string, number[]][] = [
  ['GM System On', GM_SYSTEM_ON],
  ['GM System Off', GM_SYSTEM_OFF],
  ['GM2 System On', GM2_SYSTEM_ON],
  ['XG System On', XG_SYSTEM_ON],
  ['XG All Parameter Reset', XG_ALL_PARAMETER_RESET],
  ['GS Reset', GS_RESET],
  ['GS System Mode Set', GS_SYSTEM_MODE_SET],
  ['XG System On for device 2', [0xf0, 0x43, 0x12, 0x4c, 0x00, 0x00, 0x7e, 0x00, 0xf7]],
];

const NON_RESET_SYSEX: [string, number[]][] = [
  ['XG part mode', XG_PART_MODE],
  ['XG master volume', XG_MASTER_VOLUME],
  ['universal master volume', UNIVERSAL_MASTER_VOLUME],
  ['an XG bulk dump header', [0xf0, 0x43, 0x00, 0x4c, 0x00, 0x00, 0x7e, 0x00, 0xf7]],
];

describe('isResetSysex', () => {
  test.each(RESET_SYSEX)('recognizes %s', (_, data) => {
    expect(isResetSysex(data)).toBe(true);
  });

  test.each(NON_RESET_SYSEX)('does not treat %s as a reset', (_, data) => {
    expect(isResetSysex(data)).toBe(false);
  });
});

describe('isXgSystemReset', () => {
  test.each([
    ['XG System On', XG_SYSTEM_ON],
    ['XG All Parameter Reset', XG_ALL_PARAMETER_RESET],
  ] as [string, number[]][])('recognizes %s', (_, data) => {
    expect(isXgSystemReset(data)).toBe(true);
  });

  test.each([
    ['GM System On', GM_SYSTEM_ON],
    ['GS Reset', GS_RESET],
  ] as [string, number[]][])('does not treat %s as an XG reset', (_, data) => {
    expect(isXgSystemReset(data)).toBe(false);
  });
});
