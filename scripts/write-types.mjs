// Publishes the declarations emitted by tsc for each entry point.
//
// - dist/easycache.d.mts: ESM build, copied as is (`export default` + named exports).
// - dist/easycache.d.cts and dist/easycache.d.ts: CommonJS build. Its runtime
//   export is `module.exports = EasyCache`, so the declaration uses `export =`
//   with the public types in a merged namespace.
import { readFileSync, writeFileSync } from 'node:fs';

const source = readFileSync(new URL('../build/index.d.ts', import.meta.url), 'utf8');

if (/^\s*import\s/m.test(source)) {
  throw new Error('build/index.d.ts must not import other modules; keep public types in src/index.ts');
}

/** Splits top-level declarations, each with its leading JSDoc comment. */
function chunks(text) {
  const lines = text.split('\n');
  const out = [];
  let current = [];
  let inInterface = false;
  for (const line of lines) {
    if (current.length === 0 && line.trim() === '') continue;
    current.push(line);
    if (/^export interface .*\{$/.test(line)) inInterface = true;
    const ends = inInterface ? line === '}' : /;\s*$/.test(line) && !line.startsWith(' ');
    if (ends) {
      out.push(current.join('\n'));
      current = [];
      inInterface = false;
    } else if (line.trim() === '*/' && current[0].startsWith('/**') && out.length === 0 && current.length > 1) {
      // File header comment before the first declaration.
      if (current.join('\n').includes('JS-EasyCache')) {
        out.push(current.join('\n'));
        current = [];
      }
    }
  }
  if (current.some((line) => line.trim() !== '')) throw new Error('Unparsed declaration tail:\n' + current.join('\n'));
  return out;
}

const declaration = (chunk) => chunk.split('\n').find((line) => !/^\s*(\/\*\*|\*)/.test(line)) ?? '';

const parts = chunks(source);
const header = parts.find((chunk) => declaration(chunk) === '') ?? '';
const types = parts.filter((chunk) => /^export (interface|type) /.test(declaration(chunk)));
const handled = new Set([header, ...types]);
for (const chunk of parts) {
  if (handled.has(chunk)) continue;
  const decl = declaration(chunk);
  if (!/^(export declare const version|export declare function create|declare const EasyCache|export default EasyCache)/.test(decl)) {
    throw new Error('Unexpected declaration in build/index.d.ts, update scripts/write-types.mjs:\n' + decl);
  }
}

const indent = (text) => text.split('\n').map((line) => (line ? '    ' + line : line)).join('\n');

const cjs = `${header}
declare namespace EasyCache {
${types.map(indent).join('\n')}
}
/** Ready-to-use instance backed by localStorage, with \`create()\`, \`version\` and \`default\` attached. */
declare const EasyCache: EasyCache.EasyCacheStatic;
export = EasyCache;
`;

writeFileSync(new URL('../dist/easycache.d.mts', import.meta.url), source);
writeFileSync(new URL('../dist/easycache.d.cts', import.meta.url), cjs);
writeFileSync(new URL('../dist/easycache.d.ts', import.meta.url), cjs);
