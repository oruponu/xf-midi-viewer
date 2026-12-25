export type TextEncoding = 'utf-8' | 'shift_jis' | 'iso-8859-1';

const FULL_WIDTH_KANA = /[\u3041-\u3096\u30a1-\u30fa]/;

export function detectTextEncoding(texts: readonly Uint8Array[]): TextEncoding {
  if (decodeStrictly(texts, 'utf-8') !== null) return 'utf-8';
  // Latin-1 text such as "más" can be valid Shift_JIS too, but never decodes to full-width kana.
  const japanese = decodeStrictly(texts, 'shift_jis');
  if (japanese !== null && FULL_WIDTH_KANA.test(japanese)) return 'shift_jis';
  return 'iso-8859-1';
}

export function decodeText(bytes: Uint8Array, encoding: TextEncoding): string {
  return new TextDecoder(encoding as 'utf-8').decode(bytes);
}

function decodeStrictly(texts: readonly Uint8Array[], encoding: TextEncoding): string | null {
  const decoder = new TextDecoder(encoding as 'utf-8', { fatal: true });
  try {
    return texts.map((bytes) => decoder.decode(bytes)).join('');
  } catch {
    return null;
  }
}
