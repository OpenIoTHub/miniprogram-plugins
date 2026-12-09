// The protocol libraries, loaded the way a mini program loads them, so a
// simulator answers with the same bytes the plugin will decode.

import { openLibraries } from '../../tools/lib/libs.mjs';

const load = openLibraries();

export const lifx = load('protocols/lifx/index.js');
export const miio = load('protocols/miio/index.js');
export const tplink = load('protocols/tplink/index.js');

/** A host Buffer of a byte string, including one created in the library's vm. */
export function copyBytes(value) {
  return Buffer.from(value);
}
