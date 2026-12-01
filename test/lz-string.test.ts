import LZString from 'lz-string';
import { describe, expect, it } from 'vitest';
import { compressToUTF16, decompressFromUTF16, decompressLegacy } from '../src/lz-string.js';
import { hasLoneSurrogate, randomText } from './helpers.js';

function samples(): string[] {
  const list = ['a', 'ab', 'aaaaaaaaaaaaaaaaaaaa', 'Hello World!', 'سلام دنیا', '😀🚀👍🏽', '\u0000ÿĀ￿'];
  list.push(JSON.stringify({ rows: Array.from({ length: 200 }, (_, i) => ({ id: i, ok: i % 2 === 0 })) }));
  for (let i = 0; i < 40; i++) list.push(randomText(1 + Math.floor(Math.random() * 3000)));
  for (let i = 0; i < 40; i++) {
    let s = '';
    const n = Math.floor(Math.random() * 2000);
    for (let j = 0; j < n; j++) s += String.fromCharCode(Math.floor(Math.random() * 65536));
    list.push(s);
  }
  return list;
}

describe('lz-string port', () => {
  it('produces exactly the same output as lz-string', () => {
    for (const text of samples()) {
      expect(compressToUTF16(text)).toBe(LZString.compressToUTF16(text));
    }
  });

  it('round-trips through compressToUTF16 / decompressFromUTF16', () => {
    for (const text of samples()) {
      expect(decompressFromUTF16(compressToUTF16(text))).toBe(text);
    }
  });

  it('only emits valid UTF-16 code units', () => {
    for (const text of samples()) {
      expect(hasLoneSurrogate(compressToUTF16(text))).toBe(false);
    }
  });

  it('reads the raw 1.x format (LZString.compress)', () => {
    for (const text of samples()) {
      expect(decompressLegacy(LZString.compress(text))).toBe(text);
    }
  });

  it('reports corrupt or truncated input as null', () => {
    expect(decompressFromUTF16('')).toBeNull();
    expect(decompressLegacy('')).toBeNull();
    const packed = compressToUTF16('a fairly long string that compresses into several characters');
    expect(decompressFromUTF16(packed.slice(0, 3))).toBeNull();
  });
});
