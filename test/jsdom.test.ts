// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import EasyCache, { create } from '../src/index.js';
import { hasLoneSurrogate, randomText } from './helpers.js';

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

describe('in a browser-like environment (jsdom)', () => {
  it('the default instance uses window.localStorage', () => {
    expect(EasyCache.supported()).toBe(true);
    EasyCache.set('data', { name: 'Hemn', age: 26 }, 2);
    expect(EasyCache.get<{ name: string }>('data')?.name).toBe('Hemn');
    expect(localStorage.getItem('EasyCache::data')).not.toBeNull();
  });

  it('flush() leaves non-EasyCache data alone', () => {
    localStorage.setItem('outside-cache', 'not part of EasyCache');
    EasyCache.set('k', 'bla', 100);
    EasyCache.flush();
    expect(EasyCache.get('k')).toBeNull();
    expect(localStorage.getItem('outside-cache')).toBe('not part of EasyCache');
  });

  it('can use sessionStorage', () => {
    const session = create({ storage: 'session' });
    session.set('k', 'v');
    expect(sessionStorage.getItem('EasyCache::k')).toBe('2||sp|v');
    expect(localStorage.length).toBe(0);
  });

  it('stores compressed data that the real Storage keeps intact', () => {
    const value = JSON.stringify({ text: randomText(5000), list: Array(500).fill('سلام') });
    EasyCache.set('big', value);
    const raw = localStorage.getItem('EasyCache::big') as string;
    expect(raw.slice(0, 6)).toBe('2||sz|');
    expect(hasLoneSurrogate(raw)).toBe(false);
    expect(EasyCache.get('big')).toBe(value);
  });

  it('returns false instead of throwing when the real quota is exceeded', () => {
    const cache = create({ compress: false });
    expect(cache.set('huge', randomText(5_100_000))).toBe(false);
    expect(cache.set('small', 'still works')).toBe(true);
  });

  it('evicts to make room under the real quota', () => {
    const cache = create({ compress: false });
    expect(cache.set('a', randomText(2_000_000), 1)).toBe(true);
    expect(cache.set('b', randomText(2_000_000), 10)).toBe(true);
    expect(cache.set('c', randomText(2_000_000), 5)).toBe(true);
    expect(cache.has('a')).toBe(false);
    expect(cache.has('b')).toBe(true);
    expect(cache.has('c')).toBe(true);
  });
});
