import LZString from 'lz-string';
import type { StorageLike } from '../src/index.js';

export type Failure = { error: unknown } | undefined;

/**
 * In-memory Web Storage. The quota counts key and value lengths in UTF-16
 * code units, like browsers and jsdom do.
 */
export class MemoryStorage implements StorageLike {
  readonly map = new Map<string, string>();
  quota: number;
  fail?: (key: string, value: string) => Failure;

  constructor(quota = Infinity, fail?: (key: string, value: string) => Failure) {
    this.quota = quota;
    this.fail = fail;
  }

  get length(): number {
    return this.map.size;
  }

  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }

  getItem(key: string): string | null {
    const value = this.map.get(key);
    return value === undefined ? null : value;
  }

  setItem(key: string, value: string): void {
    const text = String(value);
    const failure = this.fail?.(key, text);
    if (failure) throw failure.error;
    const current = this.map.get(key);
    const currentSize = current === undefined ? 0 : key.length + current.length;
    if (this.used() - currentSize + key.length + text.length > this.quota) throw quotaError();
    this.map.set(key, text);
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }

  used(): number {
    let total = 0;
    this.map.forEach((value, key) => {
      total += key.length + value.length;
    });
    return total;
  }

  keys(): string[] {
    return Array.from(this.map.keys());
  }
}

export function quotaError(name = 'QuotaExceededError', code = 22): Error {
  const error = new Error('quota exceeded') as Error & { code: number };
  error.name = name;
  error.code = code;
  return error;
}

/** Random text that does not compress well (Arabic-script letters). */
export function randomText(length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) out += String.fromCharCode(0x0600 + Math.floor(Math.random() * 200));
  return out;
}

export function hasLoneSurrogate(text: string): boolean {
  return /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);
}

/** Writes an entry exactly the way EasyCache 1.x did. */
export function writeLegacy(
  storage: StorageLike,
  key: string,
  value: unknown,
  options: { bucket?: string; minutes?: number; now?: number } = {},
): void {
  const bucket = options.bucket ?? '';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  const base = 'EasyCache-' + bucket + key;
  storage.setItem(base, text ? LZString.compress(text) : text);
  if (options.minutes) {
    const nowMinutes = Math.floor((options.now ?? Date.now()) / 60000);
    storage.setItem(base + '-cacheexpiration', String(nowMinutes + options.minutes));
  }
}
