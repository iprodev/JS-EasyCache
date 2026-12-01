import { readFileSync } from 'node:fs';
import terser from '@rollup/plugin-terser';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

const banner = `/*!
 * JS-EasyCache v${pkg.version}
 * https://github.com/iprodev/JS-EasyCache
 * (c) 2015-2026 Hemin Chawroka Yekshava (iProDev) - MIT License
 * Compression adapted from lz-string (c) 2013 pieroxy - MIT License
 */`;

const umd = { format: 'umd', name: 'EasyCache', exports: 'default', banner };

export default [
  {
    input: 'build/index.js',
    output: { file: 'dist/easycache.mjs', format: 'es', banner },
  },
  {
    input: 'build/default.js',
    output: [
      { file: 'dist/easycache.cjs', format: 'cjs', exports: 'default', banner },
      { ...umd, file: 'dist/easycache.js' },
      {
        ...umd,
        file: 'dist/easycache.min.js',
        plugins: [terser({ format: { comments: /^!/ } })],
      },
    ],
  },
];
