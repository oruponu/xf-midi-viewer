export const GM_SYSTEM_ON: readonly number[] = [0xf0, 0x7e, 0x7f, 0x09, 0x01, 0xf7];
export const XG_SYSTEM_ON: readonly number[] = [
  0xf0, 0x43, 0x10, 0x4c, 0x00, 0x00, 0x7e, 0x00, 0xf7,
];

export function isResetSysex(data: readonly number[]): boolean {
  return (
    isGmSystemMessage(data) || isXgSystemReset(data) || isGsReset(data) || isGsSystemModeSet(data)
  );
}

function isGmSystemMessage(data: readonly number[]): boolean {
  return (
    data.length === 6 && data[1] === 0x7e && data[3] === 0x09 && data[4]! < 0x10 && data[5] === 0xf7
  );
}

export function isXgSystemReset(data: readonly number[]): boolean {
  return (
    data.length === 9 &&
    data[1] === 0x43 &&
    (data[2]! & 0xf0) === 0x10 &&
    data[3] === 0x4c &&
    data[4] === 0x00 &&
    data[5] === 0x00 &&
    (data[6] === 0x7e || data[6] === 0x7f) &&
    data[7] === 0x00 &&
    data[8] === 0xf7
  );
}

function isGsReset(data: readonly number[]): boolean {
  return (
    data.length === 11 &&
    data[1] === 0x41 &&
    data[3] === 0x42 &&
    data[4] === 0x12 &&
    data[5] === 0x40 &&
    data[6] === 0x00 &&
    data[7] === 0x7f &&
    data[8] === 0x00 &&
    data[10] === 0xf7
  );
}

function isGsSystemModeSet(data: readonly number[]): boolean {
  return (
    data.length >= 8 &&
    data[1] === 0x41 &&
    data[3] === 0x42 &&
    data[4] === 0x12 &&
    data[5] === 0x00 &&
    data[6] === 0x00 &&
    data[7] === 0x7f
  );
}
