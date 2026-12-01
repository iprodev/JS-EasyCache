// Entry for the CommonJS and UMD builds: exports the default instance only, so
// `require('js-easycache')` and the `EasyCache` browser global are the cache
// object itself (with `create`, `version` and `default` attached).
import EasyCache from './index.js';

export default EasyCache;
