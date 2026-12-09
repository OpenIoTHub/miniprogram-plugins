// Loads libs/ as a mini program does: CommonJS files with relative requires,
// one module cache for the run, so libs/protocols/esphome and the files it
// requires share their instances.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const LIBS = fileURLToPath(new URL('../../../libs/', import.meta.url));

export function loader() {
  const cache = new Map();
  function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} };
    cache.set(file, module);
    const source = readFileSync(file, 'utf8');
    vm.runInThisContext(`(function (require, module, exports) {${source}\n})`, { filename: file })(
      (request) => load(path.resolve(path.dirname(file), request)),
      module,
      module.exports,
    );
    return module.exports;
  }
  return (relative) => load(path.join(LIBS, relative));
}

/** The ESPHome library and the files the tests reach into. */
export function loadEsphome() {
  const load = loader();
  return {
    esphome: load('protocols/esphome/index.js'),
    frames: load('protocols/esphome/frames.js'),
    protobuf: load('protocols/esphome/protobuf.js'),
    messages: load('protocols/esphome/messages.js'),
    mapping: load('protocols/esphome/mapping.js'),
    entities: load('entities/index.js'),
    noise: load('crypto/noise.js'),
    bytes: load('bytes/bytes.js'),
  };
}
