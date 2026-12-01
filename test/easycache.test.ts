import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EasyCache, { create, version, type EasyCacheOptions } from '../src/index.js';
import { MemoryStorage, hasLoneSurrogate, quotaError, randomText } from './helpers.js';

const START = Date.UTC(2026, 11, 1, 12, 0, 0, 0);
const MINUTE = 60_000;

function setup(options: EasyCacheOptions = {}, storage = new MemoryStorage()) {
  return { storage, cache: create({ storage, ...options }) };
}

function advance(ms: number): void {
  vi.setSystemTime(Date.now() + ms);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('set() and get()', () => {
  it('round-trips strings and JSON values', () => {
    const { cache } = setup();
    const values: Array<[string, unknown]> = [
      ['string', 'Hello World!'],
      ['empty', ''],
      ['number', 42],
      ['float', -1.5],
      ['zero', 0],
      ['true', true],
      ['false', false],
      ['null', null],
      ['array', ['a', 1, null, { b: [2] }]],
      ['object', { name: 'Hemn', age: 26, tags: ['x'] }],
      ['persian', 'سلام دنیا — کش'],
      ['emoji', '😀 🚀 👍🏽'],
    ];
    for (const [key, value] of values) {
      expect(cache.set(key, value)).toBe(true);
      expect(cache.get(key)).toEqual(value);
    }
  });

  it('keeps strings that look like JSON as strings', () => {
    const { cache } = setup();
    for (const value of ['123', 'true', 'null', '"x"', '{"a":1}', '[1,2]']) {
      cache.set('k', value);
      expect(cache.get('k')).toBe(value);
    }
  });

  it('returns null for missing keys', () => {
    const { cache } = setup();
    expect(cache.get('missing')).toBeNull();
  });

  it('accepts finite numbers as keys and rejects other key types', () => {
    const { cache } = setup();
    cache.set(7, 'seven');
    expect(cache.get('7')).toBe('seven');
    for (const bad of [undefined, null, {}, NaN, Infinity, Symbol('k')]) {
      expect(() => cache.set(bad as never, 1)).toThrow(TypeError);
      expect(() => cache.get(bad as never)).toThrow(TypeError);
    }
  });

  it('refuses values JSON cannot represent and leaves storage untouched', () => {
    const { cache, storage } = setup();
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(cache.set('u', undefined)).toBe(false);
    expect(cache.set('f', () => 1)).toBe(false);
    expect(cache.set('s', Symbol('x'))).toBe(false);
    expect(cache.set('c', circular)).toBe(false);
    expect(storage.length).toBe(0);
  });

  it('stores each item in a single storage entry', () => {
    const { cache, storage } = setup();
    cache.set('a', 'value', 5);
    expect(storage.keys()).toEqual(['EasyCache::a']);
  });

  it('removes the old expiry when a value is overwritten without one', () => {
    const { cache } = setup();
    cache.set('k', 'v1', 1);
    cache.set('k', 'v2');
    advance(10 * MINUTE);
    expect(cache.get('k')).toBe('v2');
  });

  it('supports keys that contain ":" or the 1.x expiry suffix', () => {
    const { cache } = setup();
    cache.set('a:b', 1);
    cache.set('a', 2);
    cache.set('report-cacheexpiration-2026', 3);
    cache.set('x-cacheexpiration', 'user value');
    cache.set('x', 'other', 10);
    expect(cache.get('a:b')).toBe(1);
    expect(cache.get('a')).toBe(2);
    expect(cache.get('x-cacheexpiration')).toBe('user value');
    cache.flush();
    expect(cache.keys()).toEqual([]);
  });
});

describe('expiration', () => {
  it('expires exactly after the given minutes, regardless of the second it was set', () => {
    vi.setSystemTime(START + 59_900); // 12:00:59.900
    const { cache } = setup();
    cache.set('k', 'v', 1);
    advance(200);
    expect(cache.get('k')).toBe('v');
    advance(MINUTE - 201);
    expect(cache.get('k')).toBe('v');
    advance(1);
    expect(cache.get('k')).toBeNull();
  });

  it('honours fractional minutes', () => {
    const { cache } = setup();
    cache.set('half', 'v', 0.5);
    cache.set('long', 'v', 1.9);
    advance(29_999);
    expect(cache.get('half')).toBe('v');
    advance(1);
    expect(cache.get('half')).toBeNull();
    advance(84_000); // 114 s total
    expect(cache.get('long')).toBeNull();
  });

  it('converts numeric strings instead of concatenating them', () => {
    const { cache } = setup();
    cache.set('k', 'v', '5');
    expect(cache.ttl('k')).toBe(5);
    advance(5 * MINUTE);
    expect(cache.get('k')).toBeNull();
  });

  it('treats 0, Infinity, null and undefined as "never expires"', () => {
    const { cache } = setup();
    cache.set('a', 1, 0);
    cache.set('b', 1, Infinity);
    cache.set('c', 1, null);
    cache.set('d', 1);
    advance(100 * 365 * 24 * 60 * MINUTE);
    expect([cache.get('a'), cache.get('b'), cache.get('c'), cache.get('d')]).toEqual([1, 1, 1, 1]);
  });

  it('throws on invalid times instead of storing with a wrong expiry', () => {
    const { cache, storage } = setup();
    for (const bad of [-1, NaN, 'abc', '', ' ', {}, [], true]) {
      expect(() => cache.set('k', 'v', bad as never)).toThrow(TypeError);
    }
    expect(storage.length).toBe(0);
  });

  it('applies defaultTtl, which an explicit 0 overrides', () => {
    const { cache } = setup({ defaultTtl: 2 });
    cache.set('default', 'v');
    cache.set('forever', 'v', 0);
    expect(cache.ttl('default')).toBe(2);
    expect(cache.ttl('forever')).toBe(Infinity);
  });

  it('treats absurdly long times as no expiry', () => {
    const { cache } = setup();
    cache.set('k', 'v', 1e300);
    expect(cache.ttl('k')).toBe(Infinity);
  });

  it('drops entries whose expiry is not a valid number', () => {
    const { cache, storage } = setup();
    storage.setItem('EasyCache::k', '2|not-a-number|sp|v');
    expect(cache.get('k')).toBeNull();
    expect(storage.length).toBe(0);
  });
});

describe('has(), ttl(), keys(), remove()', () => {
  it('has() distinguishes a stored null from a missing key', () => {
    const { cache } = setup();
    cache.set('nothing', null);
    expect(cache.get('nothing')).toBeNull();
    expect(cache.has('nothing')).toBe(true);
    expect(cache.has('missing')).toBe(false);
  });

  it('has() and ttl() respect expiry', () => {
    const { cache } = setup();
    cache.set('k', 'v', 2);
    advance(30_000);
    expect(cache.ttl('k')).toBeCloseTo(1.5, 10);
    advance(90_000);
    expect(cache.has('k')).toBe(false);
    expect(cache.ttl('k')).toBeNull();
  });

  it('keys() lists live keys of the current bucket and purges expired ones', () => {
    const { cache, storage } = setup();
    cache.set('a', 1);
    cache.set('b', 2, 1);
    cache.setBucket('other');
    cache.set('c', 3);
    cache.resetBucket();
    advance(MINUTE);
    expect(cache.keys()).toEqual(['a']);
    expect(storage.keys()).toEqual(['EasyCache::a', 'EasyCache:other:c']);
  });

  it('remove() deletes a single entry', () => {
    const { cache } = setup();
    cache.set('a', 1);
    cache.set('b', 2);
    cache.remove('a');
    expect(cache.get('a')).toBeNull();
    expect(cache.get('b')).toBe(2);
  });
});

describe('buckets', () => {
  it('never mixes up bucket and key boundaries', () => {
    const { cache } = setup();
    cache.setBucket('a');
    cache.set('bc', 'from a');
    cache.setBucket('ab');
    expect(cache.get('c')).toBeNull();
  });

  it('flush() in one bucket keeps buckets that share its prefix', () => {
    const { cache } = setup();
    cache.setBucket('library');
    cache.set('x', 'kept');
    cache.setBucket('lib');
    cache.set('y', 'flushed');
    cache.flush();
    expect(cache.get('y')).toBeNull();
    cache.setBucket('library');
    expect(cache.get('x')).toBe('kept');
  });

  it('keeps the default bucket separate', () => {
    const { cache } = setup();
    cache.set('k', 'root');
    cache.setBucket('BUCKETONE');
    cache.set('k', 'bucket');
    expect(cache.get('k')).toBe('bucket');
    cache.flush();
    expect(cache.get('k')).toBeNull();
    cache.resetBucket();
    expect(cache.getBucket()).toBe('');
    expect(cache.get('k')).toBe('root');
  });

  it('escapes ":" and "%" in bucket names', () => {
    const { cache } = setup();
    cache.setBucket('a:b');
    cache.set('c', 1);
    cache.setBucket('a');
    expect(cache.get('b:c')).toBeNull();
    cache.setBucket('a%3Ab');
    expect(cache.get('c')).toBeNull();
  });

  it('flushAll() clears every bucket but nothing outside the namespace', () => {
    const { cache, storage } = setup();
    storage.setItem('outside', 'kept');
    cache.set('a', 1);
    cache.setBucket('b');
    cache.set('b', 2);
    cache.flushAll();
    expect(storage.keys()).toEqual(['outside']);
  });

  it('flushExpired() only removes expired entries of the current bucket', () => {
    const { cache, storage } = setup();
    storage.setItem('outside', 'kept');
    cache.set('live', 'bla', 2);
    cache.set('dead', 'blech', 1 / 60);
    cache.setBucket('other');
    cache.set('dead', 'other bucket', 1 / 60);
    cache.resetBucket();
    advance(1500);
    cache.flushExpired();
    expect(storage.keys().sort()).toEqual(['EasyCache::live', 'EasyCache:other:dead', 'outside']);
  });

  it('instances are independent', () => {
    const storage = new MemoryStorage();
    const a = create({ storage, bucket: 'a' });
    const b = create({ storage, bucket: 'b' });
    a.set('k', 'from a');
    b.set('k', 'from b');
    expect(a.get('k')).toBe('from a');
    expect(b.get('k')).toBe('from b');
  });

  it('separate namespaces do not see each other', () => {
    const storage = new MemoryStorage();
    create({ storage, namespace: 'app1' }).set('k', 1);
    const other = create({ storage, namespace: 'app2' });
    expect(other.get('k')).toBeNull();
    other.flushAll();
    expect(create({ storage, namespace: 'app1' }).get('k')).toBe(1);
  });
});

describe('compression', () => {
  it('compresses large values and never produces lone surrogates', () => {
    const { cache, storage } = setup({ compressThreshold: 0 });
    for (let i = 0; i < 300; i++) {
      const value = JSON.stringify({ id: i, note: 'سلام ' + i, items: Array(60).fill(i), r: Math.random() });
      cache.set('k', value);
      const raw = storage.getItem('EasyCache::k') as string;
      expect(raw.slice(0, 6)).toBe('2||sz|');
      expect(hasLoneSurrogate(raw)).toBe(false);
      expect(cache.get('k')).toBe(value);
    }
  });

  it('stores repetitive data compressed and smaller', () => {
    const { cache, storage } = setup();
    const value = { rows: Array.from({ length: 500 }, (_, i) => ({ id: i, status: 'active' })) };
    cache.set('big', value);
    const raw = storage.getItem('EasyCache::big') as string;
    expect(raw.slice(0, 6)).toBe('2||jz|');
    expect(raw.length).toBeLessThan(JSON.stringify(value).length / 4);
    expect(cache.get('big')).toEqual(value);
  });

  it('keeps small values plain', () => {
    const { cache, storage } = setup();
    cache.set('small', 'thevalue');
    expect(storage.getItem('EasyCache::small')).toBe('2||sp|thevalue');
  });

  it('keeps values plain when compression would not help', () => {
    const { cache, storage } = setup({ compressThreshold: 0 });
    cache.set('k', 'ab');
    expect(storage.getItem('EasyCache::k')).toBe('2||sp|ab');
  });

  it('can be disabled', () => {
    const { cache, storage } = setup({ compress: false });
    const value = 'a'.repeat(5000);
    cache.set('k', value);
    expect(storage.getItem('EasyCache::k')).toBe('2||sp|' + value);
  });

  it('round-trips large random Unicode text', () => {
    const { cache } = setup({ compressThreshold: 0 });
    const value = randomText(20_000) + '😀'.repeat(100);
    cache.set('k', value);
    expect(cache.get('k')).toBe(value);
  });

  it('drops corrupt compressed payloads instead of returning garbage', () => {
    const { cache, storage } = setup();
    storage.setItem('EasyCache::k', '2||jz|' + String.fromCharCode(0x7fff, 0x41, 0x7000));
    expect(cache.get('k')).toBeNull();
    expect(storage.length).toBe(0);
  });

  it('drops entries in an unknown format', () => {
    const { cache, storage } = setup();
    for (const raw of ['plain', '3||sp|x', '2|sp|x', '2||xp|x', '2||sx|x', '2||jp|{bad json']) {
      storage.setItem('EasyCache::k', raw);
      expect(cache.get('k')).toBeNull();
      expect(storage.length).toBe(0);
    }
  });
});

describe('quota handling', () => {
  it('evicts soonest-expiring entries first and keeps entries without expiry', () => {
    const storage = new MemoryStorage(400);
    const { cache } = setup({ compress: false }, storage);
    cache.set('forever', randomText(80));
    cache.set('late', randomText(80), 30);
    cache.set('soon', randomText(80), 5);
    expect(cache.set('new', randomText(120), 10)).toBe(true);
    expect(cache.has('soon')).toBe(false);
    expect(cache.has('late')).toBe(true);
    expect(cache.has('forever')).toBe(true);
    expect(cache.has('new')).toBe(true);
  });

  it('purges expired entries in every bucket before evicting live ones', () => {
    const storage = new MemoryStorage(400);
    const { cache } = setup({ compress: false }, storage);
    cache.setBucket('other');
    cache.set('stale', randomText(150), 1);
    cache.resetBucket();
    cache.set('live', randomText(80), 1);
    advance(2 * MINUTE);
    cache.set('live', randomText(80), 10);
    expect(cache.set('new', randomText(150))).toBe(true);
    expect(cache.has('live')).toBe(true);
    expect(storage.keys().some((key) => key.indexOf('other') !== -1)).toBe(false);
  });

  it('returns false without throwing when the value can never fit', () => {
    const storage = new MemoryStorage(200);
    const { cache } = setup({ compress: false }, storage);
    cache.set('k', 'old');
    expect(cache.set('k', randomText(500), 5)).toBe(false);
    // A failed set must not leave the previous value behind.
    expect(cache.get('k')).toBeNull();
  });

  it('warns with the key that was actually evicted', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const storage = new MemoryStorage(300);
    const { cache } = setup({ compress: false, warnings: true }, storage);
    cache.set('old1', randomText(100), 1);
    cache.set('old2', randomText(100), 2);
    cache.set('newKey', randomText(150), 3);
    const evicted = warn.mock.calls.map((call) => String(call[0])).filter((m) => m.indexOf('evicted') !== -1);
    expect(evicted.length).toBeGreaterThan(0);
    for (const message of evicted) expect(message).not.toContain('newKey');
    expect(evicted[0]).toContain("'old1'");
  });

  it('handles storages that throw when overwriting an existing key', () => {
    const storage = new MemoryStorage(Infinity, (key) =>
      storage.map.has(key) ? { error: quotaError('QUOTA_EXCEEDED_ERR', 22) } : undefined,
    );
    const { cache } = setup({}, storage);
    cache.set('k', 'v1');
    expect(cache.set('k', 'v2')).toBe(true);
    expect(cache.get('k')).toBe('v2');
  });

  it.each([
    ['QuotaExceededError', 22],
    ['NS_ERROR_DOM_QUOTA_REACHED', 1014],
    ['QUOTA_EXCEEDED_ERR', 22],
    ['SomethingElse', 22],
  ])('recognises %s (code %i) as a quota error', (name, code) => {
    const storage = new MemoryStorage(Infinity);
    const { cache } = setup({}, storage);
    cache.set('stale', 'x', 1);
    advance(2 * MINUTE);
    let first = true;
    storage.fail = (key) => {
      if (key === 'EasyCache::k' && first) {
        first = false;
        return { error: quotaError(name, code) };
      }
      return undefined;
    };
    expect(cache.set('k', 'v')).toBe(true);
  });

  it('does not throw on non-quota storage errors', () => {
    const storage = new MemoryStorage(Infinity, (key) =>
      key.indexOf('__probe__') === -1 ? { error: new Error('disk on fire') } : undefined,
    );
    const { cache } = setup({}, storage);
    expect(cache.set('k', 'v', 5)).toBe(false);
    expect(cache.get('k')).toBeNull();
  });
});

describe('supported() and unavailable storage', () => {
  it('is false when accessing localStorage throws', () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('SecurityError');
      },
    });
    try {
      const cache = create();
      expect(cache.supported()).toBe(false);
      expect(cache.set('k', 'v')).toBe(false);
      expect(cache.get('k')).toBeNull();
      expect(cache.has('k')).toBe(false);
      expect(cache.ttl('k')).toBeNull();
      expect(cache.keys()).toEqual([]);
      expect(() => {
        cache.remove('k');
        cache.flush();
        cache.flushExpired();
        cache.flushAll();
        cache.flushLegacy();
      }).not.toThrow();
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  it('is false when there is no storage at all (e.g. Node.js without Web Storage)', () => {
    const cache = create({ storage: 'session' });
    const scope = globalThis as { sessionStorage?: unknown };
    if (scope.sessionStorage === undefined) expect(cache.supported()).toBe(false);
  });

  it('does not crash when setItem throws a non-error value', () => {
    const storage = new MemoryStorage(Infinity, () => ({ error: undefined }));
    const { cache } = setup({}, storage);
    expect(cache.supported()).toBe(false);
  });

  it('treats a zero quota as unsupported but a full storage as supported', () => {
    expect(setup({}, new MemoryStorage(0)).cache.supported()).toBe(false);
    const full = new MemoryStorage(Infinity);
    full.setItem('other', 'x');
    full.quota = 0;
    expect(setup({}, full).cache.supported()).toBe(true);
  });

  it('getOrSet() still calls the factory when storage is unavailable', async () => {
    const { cache } = setup({}, new MemoryStorage(0));
    await expect(cache.getOrSet('k', () => 'fresh')).resolves.toBe('fresh');
  });
});

describe('misbehaving storage', () => {
  it('never throws when storage methods fail after the support check', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const storage = new MemoryStorage();
    const cache = create({ storage, warnings: true });
    expect(cache.supported()).toBe(true);
    cache.set('k', 'v', 5);
    const boom = (): never => {
      throw new Error('storage exploded');
    };
    storage.getItem = boom;
    storage.removeItem = boom;
    storage.key = boom;
    expect(cache.get('k')).toBeNull();
    expect(cache.has('k')).toBe(false);
    expect(cache.keys()).toEqual([]);
    expect(() => {
      cache.remove('k');
      cache.flush();
      cache.flushExpired();
      cache.flushAll();
      cache.flushLegacy();
    }).not.toThrow();
    expect(warn).toHaveBeenCalled();
  });

  it('rejects expiry values beyond the maximum date', () => {
    const { cache, storage } = setup();
    storage.setItem('EasyCache::k', '2|zzzzzzzzzzzz|sp|v');
    expect(cache.get('k')).toBeNull();
  });
});

describe('getOrSet()', () => {
  it('returns cached values without calling the factory', async () => {
    const { cache } = setup();
    cache.set('k', { cached: true });
    const factory = vi.fn(() => ({ cached: false }));
    await expect(cache.getOrSet('k', factory)).resolves.toEqual({ cached: true });
    expect(factory).not.toHaveBeenCalled();
  });

  it('caches the factory result with the given time', async () => {
    const { cache } = setup();
    await expect(cache.getOrSet('k', () => Promise.resolve([1, 2]), 5)).resolves.toEqual([1, 2]);
    expect(cache.get('k')).toEqual([1, 2]);
    expect(cache.ttl('k')).toBe(5);
  });

  it('shares one factory call between concurrent callers', async () => {
    const { cache } = setup();
    let resolve!: (value: string) => void;
    const factory = vi.fn(() => new Promise<string>((r) => (resolve = r)));
    const first = cache.getOrSet('k', factory);
    const second = cache.getOrSet('k', factory);
    resolve('done');
    await expect(Promise.all([first, second])).resolves.toEqual(['done', 'done']);
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('does not cache rejections or synchronous throws', async () => {
    const { cache } = setup();
    await expect(cache.getOrSet('k', () => Promise.reject(new Error('api down')))).rejects.toThrow('api down');
    await expect(
      cache.getOrSet('k', () => {
        throw new Error('sync');
      }),
    ).rejects.toThrow('sync');
    expect(cache.has('k')).toBe(false);
    await expect(cache.getOrSet('k', () => 'ok')).resolves.toBe('ok');
  });

  it('returns a cached null without calling the factory', async () => {
    const { cache } = setup();
    cache.set('k', null);
    const factory = vi.fn(() => 'x');
    await expect(cache.getOrSet('k', factory)).resolves.toBeNull();
    expect(factory).not.toHaveBeenCalled();
  });

  it('stores into the bucket that was active when it was called', async () => {
    const { cache } = setup();
    cache.setBucket('a');
    const pending = cache.getOrSet('k', () => Promise.resolve('value'));
    cache.setBucket('b');
    await pending;
    expect(cache.get('k')).toBeNull();
    cache.setBucket('a');
    expect(cache.get('k')).toBe('value');
  });

  it('rejects invalid arguments', async () => {
    const { cache } = setup();
    await expect(cache.getOrSet('k', 'nope' as never)).rejects.toThrow(TypeError);
    await expect(cache.getOrSet('k', () => 1, -5)).rejects.toThrow(TypeError);
    await expect(cache.getOrSet(undefined as never, () => 1)).rejects.toThrow(TypeError);
  });
});

describe('warnings', () => {
  it('are off by default and can be toggled', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { cache, storage } = setup();
    storage.setItem('EasyCache::k', 'garbage');
    cache.get('k');
    expect(warn).not.toHaveBeenCalled();
    cache.enableWarnings();
    storage.setItem('EasyCache::k', 'garbage');
    cache.get('k');
    expect(warn).toHaveBeenCalledTimes(1);
    cache.enableWarnings(false);
    storage.setItem('EasyCache::k', 'garbage');
    cache.get('k');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('survive a missing console', () => {
    const original = globalThis.console;
    const { cache } = setup({ warnings: true });
    (globalThis as { console?: unknown }).console = undefined;
    try {
      expect(cache.set('u', undefined)).toBe(false);
    } finally {
      globalThis.console = original;
    }
  });
});

describe('options validation', () => {
  it.each<[string, unknown]>([
    ['namespace', ''],
    ['namespace', 'a:b'],
    ['namespace', 'EasyCache-mine'],
    ['namespace', 5],
    ['storage', 'indexeddb'],
    ['storage', {}],
    ['compressThreshold', -1],
    ['compressThreshold', NaN],
    ['defaultTtl', -1],
    ['bucket', 5],
  ])('rejects %s = %o', (name, value) => {
    expect(() => create({ [name]: value } as EasyCacheOptions)).toThrow(TypeError);
  });

  it('rejects non-object options and invalid bucket names', () => {
    expect(() => create(null as never)).toThrow(TypeError);
    const { cache } = setup();
    expect(() => cache.setBucket(undefined as never)).toThrow(TypeError);
  });
});

describe('default export', () => {
  it('is a ready instance with create(), version and a self reference', () => {
    expect(typeof EasyCache.set).toBe('function');
    expect(EasyCache.create).toBe(create);
    expect(EasyCache.version).toBe(version);
    expect(EasyCache.default).toBe(EasyCache);
  });

  it('version matches package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
    expect(version).toBe(pkg.version);
  });

  it('methods work when detached from the object', () => {
    const { cache } = setup();
    const { set, get } = cache;
    set('k', 'v');
    expect(get('k')).toBe('v');
  });
});
