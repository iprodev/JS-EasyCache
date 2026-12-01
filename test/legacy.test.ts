import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from '../src/index.js';
import { MemoryStorage, randomText, writeLegacy } from './helpers.js';

const MINUTE = 60_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.UTC(2026, 11, 1, 12, 0, 30));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('migration from EasyCache 1.x', () => {
  it('reads 1.x entries and rewrites them in the 2.x format', () => {
    const storage = new MemoryStorage();
    writeLegacy(storage, 'greeting', 'Hello World!', { minutes: 2 });
    writeLegacy(storage, 'data', { name: 'Hemn', age: 26 });
    writeLegacy(storage, 'empty', '');
    const cache = create({ storage });

    expect(cache.get('greeting')).toBe('Hello World!');
    expect(cache.get<{ name: string }>('data')?.name).toBe('Hemn');
    expect(cache.get('empty')).toBe('');
    expect(storage.keys().filter((key) => key.indexOf('EasyCache-') === 0)).toEqual([]);
    expect(storage.keys().sort()).toEqual(['EasyCache::data', 'EasyCache::empty', 'EasyCache::greeting']);
  });

  it('keeps the 1.x expiry (minute precision)', () => {
    const storage = new MemoryStorage();
    writeLegacy(storage, 'k', 'v', { minutes: 2 });
    const cache = create({ storage });
    expect(cache.ttl('k')).toBeCloseTo(1.5, 10);
    vi.setSystemTime(Date.now() + 1.5 * MINUTE);
    expect(cache.get('k')).toBeNull();
  });

  it('drops expired 1.x entries', () => {
    const storage = new MemoryStorage();
    writeLegacy(storage, 'k', 'v', { minutes: 1, now: Date.now() - 5 * MINUTE });
    const cache = create({ storage });
    expect(cache.has('k')).toBe(false);
    expect(storage.length).toBe(0);
  });

  it('migrates per bucket', () => {
    const storage = new MemoryStorage();
    writeLegacy(storage, 'k', 'in bucket', { bucket: 'lib' });
    const cache = create({ storage });
    expect(cache.get('k')).toBeNull();
    cache.setBucket('lib');
    expect(cache.get('k')).toBe('in bucket');
    expect(storage.keys()).toEqual(['EasyCache:lib:k']);
  });

  it('returns JSON-looking 1.x strings parsed, as 1.x did', () => {
    const storage = new MemoryStorage();
    writeLegacy(storage, 'n', '123');
    expect(create({ storage }).get('n')).toBe(123);
  });

  it('does not resurrect 1.x values after remove() or flush()', () => {
    const storage = new MemoryStorage();
    writeLegacy(storage, 'a', 'old a');
    writeLegacy(storage, 'b', 'old b');
    const cache = create({ storage });
    cache.remove('a');
    expect(cache.get('a')).toBeNull();
    cache.flush();
    expect(cache.get('b')).toBeNull();
  });

  it('set() replaces the 1.x entry', () => {
    const storage = new MemoryStorage();
    writeLegacy(storage, 'k', 'old', { minutes: 5 });
    const cache = create({ storage });
    cache.set('k', 'new');
    expect(storage.keys()).toEqual(['EasyCache::k']);
    expect(cache.get('k')).toBe('new');
  });

  it('can be turned off, and flushLegacy() removes 1.x data', () => {
    const storage = new MemoryStorage();
    writeLegacy(storage, 'k', 'old', { minutes: 5 });
    storage.setItem('unrelated', 'kept');
    const cache = create({ storage, migrateLegacy: false });
    expect(cache.get('k')).toBeNull();
    expect(storage.length).toBe(3);
    cache.flushLegacy();
    expect(storage.keys()).toEqual(['unrelated']);
  });

  it('ignores unreadable 1.x data', () => {
    const storage = new MemoryStorage();
    storage.setItem('EasyCache-bad', 'v');
    storage.setItem('EasyCache-bad-cacheexpiration', 'soon');
    const cache = create({ storage });
    expect(cache.get('bad')).toBeNull();
    expect(storage.length).toBe(0);
  });

  it('drops 1.x values that cannot be decompressed', () => {
    const storage = new MemoryStorage();
    storage.setItem('EasyCache-bad', String.fromCharCode(0xffff, 0xffff));
    const cache = create({ storage });
    expect(cache.get('bad')).toBeNull();
    expect(storage.length).toBe(0);
  });

  it('does not treat a 1.x expiry record as a value', () => {
    const storage = new MemoryStorage();
    writeLegacy(storage, 'a', 'v', { minutes: 5 });
    const cache = create({ storage });
    expect(cache.get('a-cacheexpiration')).toBeNull();
  });

  it('purges expired 1.x entries when storage is full', () => {
    const storage = new MemoryStorage(300);
    writeLegacy(storage, 'old', randomText(120), {
      minutes: 1,
      now: Date.now() - 10 * MINUTE,
    });
    const cache = create({ storage, compress: false });
    expect(cache.set('new', 'y'.repeat(200))).toBe(true);
    expect(storage.keys()).toEqual(['EasyCache::new']);
  });
});
