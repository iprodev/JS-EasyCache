# Changelog

All notable changes to this project are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
the project uses [Semantic Versioning](https://semver.org/).

## [2.0.0] - 2026-12-01

A rewrite in TypeScript. Data written by 1.x is migrated automatically; see
"Migrating from 1.x" in the README.

### Breaking

- Strings are returned exactly as stored. 1.x returned strings such as `'123'`,
  `'true'` or `'null'` as numbers, booleans or `null`.
- `set()` throws a `TypeError` for invalid times (negative, `NaN`, non-numeric)
  and invalid keys, and returns `true` or `false`.
- `flush()` and `flushExpired()` in the default bucket only affect the default
  bucket. Use the new `flushAll()` to clear every bucket.
- New storage layout: one entry per item under `EasyCache:<bucket>:<key>`.
- Builds moved to `dist/` (`easycache.mjs`, `easycache.cjs`, `easycache.js`,
  `easycache.min.js`). The code targets ES2015, so Internet Explorer is no longer
  supported.
- Bower support removed (`bower.json`); install from npm or a CDN.

### Fixed

- Compressed data could be corrupted or lost in browsers that do not keep
  invalid UTF-16 in Web Storage. Values are now compressed with
  `compressToUTF16`, which only produces valid characters.
- Expiration was rounded down to whole minutes, so a 1-minute item could expire
  after less than a second, `0.5` expired immediately and `1.9` lasted 1 minute.
  Expiry is now stored in milliseconds.
- A time passed as a string (`'5'`) was concatenated instead of added, setting
  the expiry hundreds of years ahead.
- Bucket and key were joined without a separator, so bucket `a` + key `bc`
  collided with bucket `ab` + key `c`, and `flush()` in bucket `lib` also wiped
  bucket `library`.
- `set()` could throw `QuotaExceededError` when writing the expiry record and
  leave the value stored without an expiry.
- A failed overwrite left an orphaned expiry record that `flush()` never removed.
- Keys containing `-cacheexpiration` were invisible to `flush()`,
  `flushExpired()` and eviction, and `<key>-cacheexpiration` collided with the
  expiry record of `<key>`.
- The eviction warning printed the key being written instead of the evicted key.
- A non-numeric expiry made an entry live forever; unreadable entries are now
  removed.
- `isOutOfSpace()` had an operator-precedence bug and crashed on an empty error.
- `set(key, undefined)` and functions stored the string `"undefined"`.
- The library referenced `window` and failed outside the main browser thread;
  the UMD wrapper also used `this`, which is `undefined` in strict ES modules.
- Quota detection: a zero quota (some private modes) is now reported as
  unsupported, and Firefox's error code 1014 is recognised.

### Added

- `create(options)` for independent instances with `storage` (`'local'`,
  `'session'` or a custom object), `bucket`, `namespace`, `defaultTtl`,
  `compress`, `compressThreshold`, `warnings` and `migrateLegacy`.
- `has()`, `ttl()`, `keys()`, `getOrSet()`, `flushAll()`, `flushLegacy()`,
  `getBucket()` and `version`.
- Automatic migration of 1.x entries, keeping their expiry.
- Compression only for values of 256 characters or more, and only when it
  saves space.
- Eviction first purges expired entries in every bucket, then evicts as few
  entries as possible from the current bucket.
- TypeScript declarations, ES module and CommonJS builds, `exports` map.
- Test suite (Vitest, Node and jsdom) and a smoke test of every build.
- GitHub Actions for CI and for publishing releases to npm with provenance;
  Dependabot configuration.

### Changed

- Build tooling: Grunt replaced with TypeScript, Rollup and Vitest. This also
  removes the vulnerable `grunt` 0.4 dependency (CVE-2020-7729, CVE-2022-1537,
  CVE-2022-0436).
- The npm package only contains `dist/`, the README, the changelog and the
  license (about 250 kB of test files were published before).
- README rewritten: npm/CDN installation, full API, migration guide and a
  security note. The demo was updated.
- License notice for the bundled lz-string code added.

## [1.0.0] - 2015-07-21

- Initial release.

[2.0.0]: https://github.com/iprodev/JS-EasyCache/compare/f5a7003...v2.0.0
[1.0.0]: https://github.com/iprodev/JS-EasyCache/commit/f5a7003
