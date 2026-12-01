// Checks the built files the way consumers load them: ESM import, CommonJS
// require, package self-reference through "exports", the UMD bundle as a
// browser global and through AMD, and the published type declarations.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const dist = (file) => new URL(`../dist/${file}`, import.meta.url);

function memoryStorage() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key: (i) => Array.from(map.keys())[i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
  };
}

function exercise(api, label) {
  assert.equal(typeof api.set, 'function', `${label}: set()`);
  assert.equal(typeof api.create, 'function', `${label}: create()`);
  assert.equal(api.default, api, `${label}: default`);
  assert.equal(api.version, pkg.version, `${label}: version`);
  const cache = api.create({ storage: memoryStorage(), bucket: 'smoke' });
  assert.equal(cache.set('k', { ok: true }, 1), true, `${label}: set`);
  // Compare as JSON: objects from a vm context have a different prototype.
  assert.equal(JSON.stringify(cache.get('k')), '{"ok":true}', `${label}: get`);
  const big = 'x'.repeat(10_000);
  cache.set('big', big);
  assert.equal(cache.get('big'), big, `${label}: compression round-trip`);
}

// ESM
const esm = await import(dist('easycache.mjs'));
exercise(esm.default, 'esm');
assert.equal(esm.create, esm.default.create, 'esm: named create');
assert.equal(esm.version, pkg.version, 'esm: named version');

// CommonJS
exercise(require('../dist/easycache.cjs'), 'cjs');

// Package "exports" (self-reference by name)
exercise((await import(pkg.name)).default, 'exports/import');
exercise(require(pkg.name), 'exports/require');

// UMD as a browser global, with a real-looking localStorage
for (const file of ['easycache.js', 'easycache.min.js']) {
  const window = { localStorage: memoryStorage() };
  window.window = window;
  window.self = window;
  const context = vm.createContext(window);
  vm.runInContext(readFileSync(dist(file), 'utf8'), context, { filename: file });
  const api = context.EasyCache;
  exercise(api, `umd global (${file})`);
  assert.equal(api.supported(), true, `${file}: uses window.localStorage`);
  api.set('greeting', 'Hello', 2);
  assert.equal(api.get('greeting'), 'Hello', `${file}: default instance`);
  assert.notEqual(window.localStorage.getItem('EasyCache::greeting'), null, `${file}: stored in localStorage`);
}

// UMD through AMD
{
  let factory;
  const define = (deps, fn) => {
    factory = typeof deps === 'function' ? deps : fn;
  };
  define.amd = {};
  const context = vm.createContext({ define });
  vm.runInContext(readFileSync(dist('easycache.min.js'), 'utf8'), context);
  exercise(factory(), 'umd amd');
}

// Type declarations: ESM uses `export default`, CommonJS uses `export =`
const esmTypes = readFileSync(dist('easycache.d.mts'), 'utf8');
const cjsTypes = readFileSync(dist('easycache.d.cts'), 'utf8');
assert.equal(readFileSync(dist('easycache.d.ts'), 'utf8'), cjsTypes, 'easycache.d.ts matches easycache.d.cts');
assert.match(esmTypes, /^export default EasyCache;$/m, 'ESM types: default export');
assert.match(cjsTypes, /^export = EasyCache;$/m, 'CJS types: export =');
for (const name of ['EasyCacheInstance', 'EasyCacheOptions', 'EasyCacheStatic', 'StorageLike', 'CacheKey', 'CacheTime']) {
  assert.match(esmTypes, new RegExp(`export (interface|type) ${name}\\b`), `ESM types export ${name}`);
  assert.match(cjsTypes, new RegExp(`export (interface|type) ${name}\\b`), `CJS types export ${name}`);
}

// Banner
assert.ok(readFileSync(dist('easycache.min.js'), 'utf8').startsWith(`/*!\n * JS-EasyCache v${pkg.version}`), 'banner');

console.log('dist smoke test passed');
