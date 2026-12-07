'use strict';

// zlib inflate for ZRLE. pako 1.0.11 (MIT), https://github.com/nodeca/pako
const pako = require('./pako_inflate.js');

const Z_SYNC_FLUSH = 2;

/** One zlib stream. Each push returns only the bytes produced by that chunk. */
function createInflate() {
  const inflate = new pako.Inflate();
  return {
    push(chunk) {
      inflate.push(chunk, Z_SYNC_FLUSH);
      if (inflate.err) throw new Error(inflate.msg || 'inflate failed');
      const result = inflate.result;
      return result ? new Uint8Array(result) : new Uint8Array(0);
    },
  };
}

module.exports = { createInflate };
