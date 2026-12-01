/**
 * LZ-based compression used by EasyCache.
 *
 * Adapted from lz-string 1.5.0 by pieroxy (MIT License):
 * https://github.com/pieroxy/lz-string
 *
 * Only the pieces EasyCache needs are kept:
 * - `compressToUTF16` / `decompressFromUTF16` produce and read strings made of
 *   valid UTF-16 code units (15 bits per char), which every browser can keep in
 *   Web Storage without corrupting them.
 * - `decompressLegacy` reads the raw 16-bit format written by EasyCache 1.x so
 *   old entries can be migrated. That format can contain lone surrogates and
 *   is never written by this version.
 *
 * Output is bit-for-bit compatible with lz-string.
 */

type CharFromInt = (value: number) => string;
type IntAt = (index: number) => number;

const fromCharCode = String.fromCharCode;

function compressCore(input: string, bitsPerChar: number, charFromInt: CharFromInt): string {
  const dictionary = new Map<string, number>();
  const pending = new Set<string>();
  const data: string[] = [];
  let dictSize = 3;
  let numBits = 2;
  let enlargeIn = 2; // Compensates for the first entry, which should not count
  let dataVal = 0;
  let dataPosition = 0;
  let w = '';

  const writeBits = (count: number, value: number): void => {
    for (let i = 0; i < count; i++) {
      dataVal = (dataVal << 1) | (value & 1);
      if (dataPosition === bitsPerChar - 1) {
        dataPosition = 0;
        data.push(charFromInt(dataVal));
        dataVal = 0;
      } else {
        dataPosition++;
      }
      value >>= 1;
    }
  };

  const shrinkEnlargeIn = (): void => {
    if (--enlargeIn === 0) {
      enlargeIn = Math.pow(2, numBits);
      numBits++;
    }
  };

  const emit = (phrase: string): void => {
    if (pending.has(phrase)) {
      const code = phrase.charCodeAt(0);
      if (code < 256) {
        writeBits(numBits, 0);
        writeBits(8, code);
      } else {
        writeBits(numBits, 1);
        writeBits(16, code);
      }
      shrinkEnlargeIn();
      pending.delete(phrase);
    } else {
      writeBits(numBits, dictionary.get(phrase) as number);
    }
    shrinkEnlargeIn();
  };

  for (let i = 0; i < input.length; i++) {
    const c = input.charAt(i);
    if (!dictionary.has(c)) {
      dictionary.set(c, dictSize++);
      pending.add(c);
    }
    const wc = w + c;
    if (dictionary.has(wc)) {
      w = wc;
    } else {
      emit(w);
      dictionary.set(wc, dictSize++);
      w = c;
    }
  }

  if (w !== '') {
    emit(w);
  }

  // End-of-stream marker
  writeBits(numBits, 2);

  // Flush the last char
  for (;;) {
    dataVal <<= 1;
    if (dataPosition === bitsPerChar - 1) {
      data.push(charFromInt(dataVal));
      break;
    }
    dataPosition++;
  }

  return data.join('');
}

function decompressCore(length: number, resetValue: number, intAt: IntAt): string | null {
  const dictionary: string[] = [];
  const result: string[] = [];
  let enlargeIn = 4;
  let dictSize = 4;
  let numBits = 3;
  let val = intAt(0);
  let position = resetValue;
  let index = 1;

  const readBits = (count: number): number => {
    const maxPower = Math.pow(2, count);
    let bits = 0;
    let power = 1;
    while (power !== maxPower) {
      const bit = val & position;
      position >>= 1;
      if (position === 0) {
        position = resetValue;
        val = intAt(index++);
      }
      bits |= (bit > 0 ? 1 : 0) * power;
      power <<= 1;
    }
    return bits;
  };

  let w: string;
  switch (readBits(2)) {
    case 0:
      w = fromCharCode(readBits(8));
      break;
    case 1:
      w = fromCharCode(readBits(16));
      break;
    case 2:
      return '';
    default:
      return null;
  }

  dictionary[3] = w;
  result.push(w);

  for (;;) {
    if (index > length) {
      return null; // Truncated stream
    }

    let code = readBits(numBits);
    switch (code) {
      case 0:
        dictionary[dictSize++] = fromCharCode(readBits(8));
        code = dictSize - 1;
        enlargeIn--;
        break;
      case 1:
        dictionary[dictSize++] = fromCharCode(readBits(16));
        code = dictSize - 1;
        enlargeIn--;
        break;
      case 2:
        return result.join('');
    }

    if (enlargeIn === 0) {
      enlargeIn = Math.pow(2, numBits);
      numBits++;
    }

    let entry: string;
    const known = dictionary[code];
    if (known !== undefined) {
      entry = known;
    } else if (code === dictSize) {
      entry = w + w.charAt(0);
    } else {
      return null; // Corrupt stream
    }
    result.push(entry);

    // Add w + entry[0] to the dictionary.
    dictionary[dictSize++] = w + entry.charAt(0);
    enlargeIn--;
    w = entry;

    if (enlargeIn === 0) {
      enlargeIn = Math.pow(2, numBits);
      numBits++;
    }
  }
}

/** Compresses `input` into a string of valid UTF-16 code units. */
export function compressToUTF16(input: string): string {
  return compressCore(input, 15, (value) => fromCharCode(value + 32)) + ' ';
}

/** Reverses {@link compressToUTF16}. Returns `null` when the input is corrupt. */
export function decompressFromUTF16(compressed: string): string | null {
  if (compressed === '') {
    return null;
  }
  return decompressCore(compressed.length, 16384, (index) => compressed.charCodeAt(index) - 32);
}

/** Reads the raw 16-bit format written by EasyCache 1.x (`LZString.compress`). */
export function decompressLegacy(compressed: string): string | null {
  if (compressed === '') {
    return null;
  }
  return decompressCore(compressed.length, 32768, (index) => compressed.charCodeAt(index));
}
