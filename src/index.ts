/**
 * JS-EasyCache
 * A tiny localStorage / sessionStorage cache with expiration, buckets,
 * quota-aware eviction and lossless compression.
 *
 * https://github.com/iprodev/JS-EasyCache
 * MIT License
 */

import { compressToUTF16, decompressFromUTF16, decompressLegacy } from './lz-string.js';

/** Library version. */
export const version = '2.0.0';

/** The subset of the Web Storage API that EasyCache uses. */
export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Cache keys are strings; finite numbers are converted to strings. */
export type CacheKey = string | number;

/**
 * Time to live in minutes. Fractions are allowed (`0.5` = 30 seconds) and
 * numeric strings are converted. `0`, `Infinity`, `null` or `undefined`
 * mean "never expires" (unless a `defaultTtl` is configured).
 */
export type CacheTime = number | string | null | undefined;

export interface EasyCacheOptions {
  /** Partition name. Items in different buckets never collide. Default: `''`. */
  bucket?: string;
  /** `'local'` (default), `'session'`, or any Storage-compatible object. */
  storage?: 'local' | 'session' | StorageLike;
  /** Key namespace shared by all buckets. Must not contain `:`. Default: `'EasyCache'`. */
  namespace?: string;
  /** Compress large values. Default: `true`. */
  compress?: boolean;
  /** Minimum value length (in characters) before compression is tried. Default: `256`. */
  compressThreshold?: number;
  /** TTL in minutes used when `set()` gets no time. Default: none (never expires). */
  defaultTtl?: CacheTime;
  /** Log warnings (evictions, failed writes, corrupt entries) to the console. Default: `false`. */
  warnings?: boolean;
  /** Read and convert entries written by EasyCache 1.x. Default: `true`. */
  migrateLegacy?: boolean;
}

export interface EasyCacheInstance {
  /**
   * Stores a value. Strings are kept as strings; anything else is stored as JSON.
   * Returns `false` when the value could not be stored (storage unavailable,
   * quota exhausted, or the value is not serialisable).
   * @throws {TypeError} for an invalid key or time.
   */
  set(key: CacheKey, value: unknown, time?: CacheTime): boolean;
  /** Returns the stored value, or `null` when it is missing or expired. */
  get<T = unknown>(key: CacheKey): T | null;
  /** Whether a non-expired entry exists (also true for a stored `null`). */
  has(key: CacheKey): boolean;
  /** Remaining lifetime in minutes, `Infinity` for entries without expiry, `null` when missing. */
  ttl(key: CacheKey): number | null;
  /** Removes one entry. */
  remove(key: CacheKey): void;
  /** Keys of all non-expired entries in the current bucket. */
  keys(): string[];
  /**
   * Returns the cached value, or calls `factory`, caches its result and returns it.
   * Concurrent calls for the same key share one `factory` call. Rejections are not cached.
   */
  getOrSet<T>(key: CacheKey, factory: () => T | PromiseLike<T>, time?: CacheTime): Promise<T>;
  /** Removes every entry in the current bucket. */
  flush(): void;
  /** Removes expired and unreadable entries in the current bucket. */
  flushExpired(): void;
  /** Removes every entry of this namespace, in all buckets, plus EasyCache 1.x entries. */
  flushAll(): void;
  /** Removes all entries written by EasyCache 1.x. */
  flushLegacy(): void;
  /** Whether the configured storage can be used. */
  supported(): boolean;
  /** Switches this instance to another bucket. */
  setBucket(bucket: string): void;
  /** Switches this instance back to the default bucket (`''`). */
  resetBucket(): void;
  /** Returns the current bucket name. */
  getBucket(): string;
  /** Turns console warnings on or off. */
  enableWarnings(enabled?: boolean): void;
}

/** The default export: a ready-to-use instance plus the factory. */
export interface EasyCacheStatic extends EasyCacheInstance {
  /** Creates an independent cache instance. */
  create(options?: EasyCacheOptions): EasyCacheInstance;
  readonly version: string;
  readonly default: EasyCacheStatic;
}

// ---------------------------------------------------------------------------
// Entry format
//
//   <format>|<expiresAt>|<type><encoding>|<payload>
//
//   format     "2"
//   expiresAt  absolute time in ms, base 36; empty = never expires
//   type       "s" string | "j" JSON
//   encoding   "p" plain | "z" compressed with compressToUTF16
//
// Storage key: <namespace>:<escaped bucket>:<key>
// ---------------------------------------------------------------------------

const FORMAT = '2';
const TYPE_STRING = 's';
const TYPE_JSON = 'j';
const PLAIN = 'p';
const COMPRESSED = 'z';
const MINUTE = 60 * 1000;
// ECMAScript max Date (epoch + 1e8 days)
const MAX_DATE = 8.64e15;
const DEFAULT_NAMESPACE = 'EasyCache';
const DEFAULT_COMPRESS_THRESHOLD = 256;
const EXPIRY_PATTERN = /^[0-9a-z]+$/;

// EasyCache 1.x layout
const LEGACY_PREFIX = 'EasyCache-';
const LEGACY_EXPIRY_SUFFIX = '-cacheexpiration';

interface Header {
  /** 0 = never expires */
  expiresAt: number;
  type: string;
  compressed: boolean;
  payloadStart: number;
}

interface Found {
  value: unknown;
}

interface Candidate {
  storageKey: string;
  key: string;
  expiresAt: number;
  size: number;
}

type ConsoleLike = { warn?: (...args: unknown[]) => void };
type GlobalScope = {
  localStorage?: StorageLike;
  sessionStorage?: StorageLike;
  console?: ConsoleLike;
};

function getGlobal(): GlobalScope {
  if (typeof globalThis === 'object' && globalThis) return globalThis as unknown as GlobalScope;
  if (typeof self === 'object' && self) return self as unknown as GlobalScope;
  if (typeof window === 'object' && window) return window as unknown as GlobalScope;
  return {};
}

function describe(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'symbol') return value.toString();
  return String(value);
}

function isQuotaError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { name, code } = error as { name?: unknown; code?: unknown };
  return (
    code === 22 ||
    code === 1014 ||
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    name === 'QUOTA_EXCEEDED_ERR'
  );
}

function toKey(key: unknown): string {
  if (typeof key === 'string') return key;
  if (typeof key === 'number' && isFinite(key)) return String(key);
  throw new TypeError('EasyCache: key must be a string or a finite number, received ' + describe(key));
}

/** Converts a time in minutes to milliseconds; 0 means "never expires". */
function toTtl(time: unknown, fallback: number): number {
  if (time === undefined || time === null) return fallback;
  const minutes = typeof time === 'string' && time.trim() !== '' ? Number(time) : time;
  if (typeof minutes !== 'number' || minutes !== minutes || minutes < 0) {
    throw new TypeError(
      'EasyCache: time must be a non-negative number of minutes, received ' + describe(time),
    );
  }
  return minutes === Infinity ? 0 : minutes * MINUTE;
}

function expiryFromTtl(ttl: number): number {
  if (!ttl) return 0;
  const expiresAt = Math.ceil(Date.now() + ttl);
  return expiresAt > MAX_DATE ? 0 : expiresAt;
}

function escapeBucket(bucket: string): string {
  return bucket.replace(/%/g, '%25').replace(/:/g, '%3A');
}

function checkBucket(bucket: unknown): string {
  if (typeof bucket !== 'string') {
    throw new TypeError('EasyCache: bucket must be a string, received ' + describe(bucket));
  }
  return bucket;
}

function isStorageLike(value: unknown): value is StorageLike {
  if (!value || typeof value !== 'object') return false;
  const s = value as Record<string, unknown>;
  return (
    typeof s.getItem === 'function' &&
    typeof s.setItem === 'function' &&
    typeof s.removeItem === 'function' &&
    typeof s.key === 'function'
  );
}

function parseEntry(raw: string): Header | null {
  if (raw.charAt(0) !== FORMAT || raw.charAt(1) !== '|') return null;
  const expiryEnd = raw.indexOf('|', 2);
  if (expiryEnd < 0 || raw.charAt(expiryEnd + 3) !== '|') return null;

  const type = raw.charAt(expiryEnd + 1);
  const encoding = raw.charAt(expiryEnd + 2);
  if ((type !== TYPE_STRING && type !== TYPE_JSON) || (encoding !== PLAIN && encoding !== COMPRESSED)) {
    return null;
  }

  let expiresAt = 0;
  const expiry = raw.slice(2, expiryEnd);
  if (expiry !== '') {
    if (!EXPIRY_PATTERN.test(expiry)) return null;
    expiresAt = parseInt(expiry, 36);
    if (!(expiresAt > 0 && expiresAt <= MAX_DATE)) return null;
  }

  return { expiresAt, type, compressed: encoding === COMPRESSED, payloadStart: expiryEnd + 4 };
}

function decodeValue(raw: string, header: Header): Found | null {
  let text: string | null = raw.slice(header.payloadStart);
  if (header.compressed) {
    text = decompressFromUTF16(text);
    // Only non-empty strings are ever compressed.
    if (!text) return null;
  }
  if (header.type === TYPE_STRING) return { value: text };
  try {
    return { value: JSON.parse(text) };
  } catch {
    return null;
  }
}

function isExpired(header: Header, now: number): boolean {
  return header.expiresAt !== 0 && header.expiresAt <= now;
}

/**
 * Creates an independent cache instance.
 *
 * @example
 * const api = create({ bucket: 'api', storage: 'session', defaultTtl: 10 });
 * api.set('user', { id: 1 });
 */
export function create(options: EasyCacheOptions = {}): EasyCacheInstance {
  if (!options || typeof options !== 'object') {
    throw new TypeError('EasyCache: options must be an object');
  }

  const namespace = options.namespace === undefined ? DEFAULT_NAMESPACE : options.namespace;
  if (
    typeof namespace !== 'string' ||
    namespace === '' ||
    namespace.indexOf(':') !== -1 ||
    namespace.indexOf(LEGACY_PREFIX) === 0
  ) {
    throw new TypeError(
      'EasyCache: namespace must be a non-empty string without ":" that does not start with "' +
        LEGACY_PREFIX +
        '" (reserved for 1.x data)',
    );
  }

  const storageOption = options.storage === undefined ? 'local' : options.storage;
  if (storageOption !== 'local' && storageOption !== 'session' && !isStorageLike(storageOption)) {
    throw new TypeError('EasyCache: storage must be "local", "session" or a Storage-compatible object');
  }

  const compressThreshold =
    options.compressThreshold === undefined ? DEFAULT_COMPRESS_THRESHOLD : options.compressThreshold;
  if (typeof compressThreshold !== 'number' || !(compressThreshold >= 0)) {
    throw new TypeError('EasyCache: compressThreshold must be a non-negative number');
  }

  const compress = options.compress !== false;
  const migrateLegacy = options.migrateLegacy !== false;
  const defaultTtl = toTtl(options.defaultTtl, 0);
  const namespacePrefix = namespace + ':';
  const inflight = new Map<string, Promise<unknown>>();

  let bucket = checkBucket(options.bucket === undefined ? '' : options.bucket);
  let warnings = !!options.warnings;
  let storage: StorageLike | null = null;
  let resolved = false;

  // -- helpers ---------------------------------------------------------------

  const warn = (message: string, error?: unknown): void => {
    if (!warnings) return;
    const out = getGlobal().console;
    if (!out || typeof out.warn !== 'function') return;
    if (error === undefined) out.warn('EasyCache: ' + message);
    else out.warn('EasyCache: ' + message, error);
  };

  const getStorage = (): StorageLike | null => {
    if (resolved) return storage;
    resolved = true;

    let candidate: StorageLike | null | undefined;
    if (typeof storageOption === 'object') {
      candidate = storageOption;
    } else {
      try {
        // Accessing the property itself can throw (e.g. blocked cookies, sandboxed iframes).
        const scope = getGlobal();
        candidate = storageOption === 'session' ? scope.sessionStorage : scope.localStorage;
      } catch (error) {
        warn('storage is not accessible', error);
      }
    }
    if (!candidate) return null;

    const probeKey = namespacePrefix + '__probe__';
    try {
      candidate.setItem(probeKey, '1');
      candidate.removeItem(probeKey);
      storage = candidate;
    } catch (error) {
      // A full storage can still be read and freed; a zero quota (some private modes) cannot.
      let usable = false;
      try {
        usable = isQuotaError(error) && candidate.length > 0;
      } catch {
        usable = false;
      }
      storage = usable ? candidate : null;
      if (!usable) warn('storage is not usable', error);
    }
    return storage;
  };

  const bucketPrefix = (): string => namespacePrefix + escapeBucket(bucket) + ':';
  const legacyPrefix = (): string => LEGACY_PREFIX + bucket;

  const getRaw = (s: StorageLike, storageKey: string): string | null => {
    try {
      return s.getItem(storageKey);
    } catch (error) {
      warn('could not read from storage', error);
      return null;
    }
  };

  const removeRaw = (s: StorageLike, storageKey: string): void => {
    try {
      s.removeItem(storageKey);
    } catch (error) {
      warn('could not remove from storage', error);
    }
  };

  /** Storage keys that start with `prefix`, collected before anything is removed. */
  const keysWithPrefix = (s: StorageLike, prefix: string): string[] => {
    const found: string[] = [];
    try {
      for (let i = 0; i < s.length; i++) {
        const storageKey = s.key(i);
        if (storageKey !== null && storageKey.indexOf(prefix) === 0) found.push(storageKey);
      }
    } catch (error) {
      warn('could not enumerate storage', error);
    }
    return found;
  };

  const encode = (text: string, type: string, expiresAt: number): string => {
    let payload = text;
    let encoding = PLAIN;
    if (compress && text.length >= compressThreshold) {
      const packed = compressToUTF16(text);
      if (packed.length < text.length) {
        payload = packed;
        encoding = COMPRESSED;
      }
    }
    return FORMAT + '|' + (expiresAt ? expiresAt.toString(36) : '') + '|' + type + encoding + '|' + payload;
  };

  /** Removes expired and unreadable entries whose storage key starts with `prefix`. */
  const purgeExpired = (s: StorageLike, prefix: string, now: number): void => {
    for (const storageKey of keysWithPrefix(s, prefix)) {
      const raw = getRaw(s, storageKey);
      if (raw === null) continue;
      const header = parseEntry(raw);
      if (header === null || isExpired(header, now)) removeRaw(s, storageKey);
    }
  };

  /** Removes expired EasyCache 1.x entries whose key starts with `prefix`. */
  const purgeExpiredLegacy = (s: StorageLike, prefix: string, now: number): void => {
    for (const expiryKey of keysWithPrefix(s, prefix)) {
      if (expiryKey.slice(-LEGACY_EXPIRY_SUFFIX.length) !== LEGACY_EXPIRY_SUFFIX) continue;
      const minutes = Number(getRaw(s, expiryKey));
      if (minutes * MINUTE <= now) {
        removeRaw(s, expiryKey.slice(0, -LEGACY_EXPIRY_SUFFIX.length));
        removeRaw(s, expiryKey);
      }
    }
  };

  const removePrefix = (s: StorageLike, prefix: string): void => {
    for (const storageKey of keysWithPrefix(s, prefix)) removeRaw(s, storageKey);
  };

  const removeLegacy = (s: StorageLike, key: string): void => {
    if (!migrateLegacy) return;
    const legacyKey = legacyPrefix() + key;
    removeRaw(s, legacyKey);
    removeRaw(s, legacyKey + LEGACY_EXPIRY_SUFFIX);
  };

  const evictionCandidates = (s: StorageLike, prefix: string, exclude: string): Candidate[] => {
    const candidates: Candidate[] = [];
    for (const storageKey of keysWithPrefix(s, prefix)) {
      if (storageKey === exclude) continue;
      const raw = getRaw(s, storageKey);
      if (raw === null) continue;
      const header = parseEntry(raw);
      candidates.push({
        storageKey,
        key: storageKey.slice(prefix.length),
        expiresAt: header && header.expiresAt ? header.expiresAt : Infinity,
        size: storageKey.length + raw.length,
      });
    }
    // Soonest expiry first; entries without expiry last; bigger entries first on ties.
    return candidates.sort((a, b) => a.expiresAt - b.expiresAt || b.size - a.size);
  };

  /**
   * Writes an encoded entry. When the quota is exceeded it frees space step by
   * step: drop the previous value of this key, purge expired entries in every
   * bucket, then evict entries of the current bucket (soonest expiry first).
   * A failed write never leaves the previous value of the key behind.
   */
  const write = (s: StorageLike, storageKey: string, key: string, raw: string): boolean => {
    let lastError: unknown;
    const attempt = (): boolean => {
      try {
        s.setItem(storageKey, raw);
        return true;
      } catch (error) {
        lastError = error;
        return false;
      }
    };

    if (attempt()) return true;

    if (isQuotaError(lastError)) {
      // Some older Safari versions throw when overwriting an existing key.
      removeRaw(s, storageKey);
      if (attempt()) return true;

      const now = Date.now();
      purgeExpired(s, namespacePrefix, now);
      if (migrateLegacy) purgeExpiredLegacy(s, LEGACY_PREFIX, now);
      if (attempt()) return true;

      // Browsers do not report free space, so retry after each eviction to evict as little as possible.
      for (const candidate of evictionCandidates(s, bucketPrefix(), storageKey)) {
        removeRaw(s, candidate.storageKey);
        warn("storage is full, evicted '" + candidate.key + "'");
        if (attempt()) return true;
      }
    }

    removeRaw(s, storageKey);
    warn("could not store '" + key + "'", lastError);
    return false;
  };

  /** Converts an EasyCache 1.x entry for `key` (if any) and returns the new raw entry. */
  const migrate = (s: StorageLike, key: string, storageKey: string): string | null => {
    if (key.slice(-LEGACY_EXPIRY_SUFFIX.length) === LEGACY_EXPIRY_SUFFIX) return null;
    const legacyKey = legacyPrefix() + key;
    const legacyValue = getRaw(s, legacyKey);
    if (legacyValue === null) return null;
    const legacyExpiry = getRaw(s, legacyKey + LEGACY_EXPIRY_SUFFIX);
    removeLegacy(s, key);

    let expiresAt = 0;
    if (legacyExpiry !== null) {
      if (!/^\d+$/.test(legacyExpiry)) return null;
      expiresAt = parseInt(legacyExpiry, 10) * MINUTE;
      if (expiresAt <= Date.now()) return null;
    }

    // 1.x stored the empty string uncompressed and everything else compressed.
    const text = legacyValue === '' ? '' : decompressLegacy(legacyValue);
    if (text === null || (text === '' && legacyValue !== '')) {
      warn("dropped unreadable 1.x entry '" + key + "'");
      return null;
    }

    // 1.x returned JSON-looking strings parsed, so keep that behaviour for old data.
    let type = TYPE_STRING;
    try {
      JSON.parse(text);
      type = TYPE_JSON;
    } catch {
      type = TYPE_STRING;
    }

    const raw = encode(text, type, expiresAt);
    write(s, storageKey, key, raw);
    return raw;
  };

  /** Returns the raw entry and its header, removing it when expired or unreadable. */
  const load = (s: StorageLike, key: string, storageKey: string): { raw: string; header: Header } | null => {
    let raw = getRaw(s, storageKey);
    if (raw === null && migrateLegacy) raw = migrate(s, key, storageKey);
    if (raw === null) return null;

    const header = parseEntry(raw);
    if (header === null) {
      warn("removed unreadable entry '" + key + "'");
      removeRaw(s, storageKey);
      return null;
    }
    if (isExpired(header, Date.now())) {
      removeRaw(s, storageKey);
      return null;
    }
    return { raw, header };
  };

  const read = (key: string): Found | null => {
    const s = getStorage();
    if (!s) return null;
    const storageKey = bucketPrefix() + key;
    const entry = load(s, key, storageKey);
    if (!entry) return null;
    const found = decodeValue(entry.raw, entry.header);
    if (!found) {
      warn("removed corrupt entry '" + key + "'");
      removeRaw(s, storageKey);
    }
    return found;
  };

  const store = (storageKey: string, key: string, value: unknown, ttl: number): boolean => {
    const s = getStorage();
    if (!s) return false;

    let type: string;
    let text: string | undefined;
    if (typeof value === 'string') {
      type = TYPE_STRING;
      text = value;
    } else {
      type = TYPE_JSON;
      try {
        text = JSON.stringify(value);
      } catch (error) {
        warn("could not serialise the value of '" + key + "'", error);
        return false;
      }
      if (text === undefined) {
        warn("'" + key + "' was not stored: " + typeof value + ' values cannot be serialised');
        return false;
      }
    }

    removeLegacy(s, key);
    return write(s, storageKey, key, encode(text, type, expiryFromTtl(ttl)));
  };

  // -- public API ------------------------------------------------------------

  const instance: EasyCacheInstance = {
    set(key, value, time) {
      const k = toKey(key);
      const ttl = toTtl(time, defaultTtl);
      return store(bucketPrefix() + k, k, value, ttl);
    },

    get<T = unknown>(key: CacheKey): T | null {
      const found = read(toKey(key));
      return found ? (found.value as T) : null;
    },

    has(key) {
      const k = toKey(key);
      const s = getStorage();
      return !!s && load(s, k, bucketPrefix() + k) !== null;
    },

    ttl(key) {
      const k = toKey(key);
      const s = getStorage();
      const entry = s && load(s, k, bucketPrefix() + k);
      if (!entry) return null;
      const { expiresAt } = entry.header;
      return expiresAt === 0 ? Infinity : Math.max(0, expiresAt - Date.now()) / MINUTE;
    },

    remove(key) {
      const k = toKey(key);
      const s = getStorage();
      if (!s) return;
      removeRaw(s, bucketPrefix() + k);
      removeLegacy(s, k);
    },

    keys() {
      const s = getStorage();
      if (!s) return [];
      const prefix = bucketPrefix();
      const now = Date.now();
      const found: string[] = [];
      for (const storageKey of keysWithPrefix(s, prefix)) {
        const raw = getRaw(s, storageKey);
        if (raw === null) continue;
        const header = parseEntry(raw);
        if (header === null || isExpired(header, now)) removeRaw(s, storageKey);
        else found.push(storageKey.slice(prefix.length));
      }
      return found;
    },

    getOrSet<T>(key: CacheKey, factory: () => T | PromiseLike<T>, time?: CacheTime): Promise<T> {
      let k: string;
      let ttl: number;
      try {
        k = toKey(key);
        ttl = toTtl(time, defaultTtl);
        if (typeof factory !== 'function') throw new TypeError('EasyCache: factory must be a function');
      } catch (error) {
        return Promise.reject(error);
      }

      const found = read(k);
      if (found) return Promise.resolve(found.value as T);

      // Bind to the bucket in use now, even if it changes before the factory settles.
      const storageKey = bucketPrefix() + k;
      const pending = inflight.get(storageKey);
      if (pending) return pending as Promise<T>;

      const promise = new Promise<T>((resolve) => resolve(factory())).then(
        (value) => {
          inflight.delete(storageKey);
          store(storageKey, k, value, ttl);
          return value;
        },
        (error: unknown) => {
          inflight.delete(storageKey);
          throw error;
        },
      );
      inflight.set(storageKey, promise);
      return promise;
    },

    flush() {
      const s = getStorage();
      if (!s) return;
      removePrefix(s, bucketPrefix());
      if (migrateLegacy) removePrefix(s, legacyPrefix());
    },

    flushExpired() {
      const s = getStorage();
      if (!s) return;
      const now = Date.now();
      purgeExpired(s, bucketPrefix(), now);
      if (migrateLegacy) purgeExpiredLegacy(s, legacyPrefix(), now);
    },

    flushAll() {
      const s = getStorage();
      if (!s) return;
      removePrefix(s, namespacePrefix);
      removePrefix(s, LEGACY_PREFIX);
    },

    flushLegacy() {
      const s = getStorage();
      if (s) removePrefix(s, LEGACY_PREFIX);
    },

    supported() {
      return getStorage() !== null;
    },

    setBucket(name) {
      bucket = checkBucket(name);
    },

    resetBucket() {
      bucket = '';
    },

    getBucket() {
      return bucket;
    },

    enableWarnings(enabled = true) {
      warnings = !!enabled;
    },
  };

  return instance;
}

function createDefault(): EasyCacheStatic {
  const api = create() as EasyCacheInstance & {
    create?: typeof create;
    version?: string;
    default?: unknown;
  };
  api.create = create;
  api.version = version;
  // Lets `require('js-easycache').default` and interop helpers find the same object.
  api.default = api;
  return api as EasyCacheStatic;
}

/** Ready-to-use instance backed by localStorage, with `create()` attached. */
const EasyCache: EasyCacheStatic = createDefault();

export default EasyCache;
