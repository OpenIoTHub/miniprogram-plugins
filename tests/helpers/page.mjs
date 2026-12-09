// A page of a mini program in a fake container, for tests of what a page does
// with the link: Page() keeps the definition, setData merges (also 'a.b'
// paths), wx.extBridge answers every call to the app, and chosen modules of
// the mini program are replaced by fakes (the link client, a protocol library).

import { readFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import vm from 'node:vm';

/** The `oih` query parameter that carries `context` (sdk/oih.js decodeContext). */
export function encodeContext(context) {
  return Buffer.from(JSON.stringify(context), 'utf8').toString('base64url');
}

/**
 * Loads `page` of the mini program in `directory` and returns an instance of
 * it. `modules` maps paths inside the mini program (`utils/link.js`) to the
 * fake they stand for. `instance.bridge` lists the calls to the app,
 * `instance.toasts` the texts of wx.showToast.
 */
export function loadPage(directory, { page = 'pages/index/index.js', modules = {} } = {}) {
  let definition = null;
  const bridge = [];
  const toasts = [];
  const wx = {
    extBridge(options) {
      bridge.push({ event: options.event, data: JSON.parse(JSON.stringify(options.data ?? {})) });
      options.success({ result: null });
    },
    showModal: (options) => options.success?.({ confirm: true }),
    showToast(options) {
      toasts.push(options.title);
      options.success?.({});
    },
    setNavigationBarTitle: (options) => options.success?.({}),
  };
  const context = vm.createContext({
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    Uint8Array,
    ArrayBuffer,
    DataView,
    wx,
    Page: (value) => {
      definition = value;
    },
  });
  const cache = new Map();
  const load = (absolute) => {
    const name = relative(directory, absolute).split(sep).join('/');
    if (Object.hasOwn(modules, name)) return modules[name];
    if (cache.has(absolute)) return cache.get(absolute).exports;
    const module = { exports: {} };
    cache.set(absolute, module);
    const wrapper = vm.runInContext(`(function (module, exports, require) {${readFileSync(absolute, 'utf8')}\n})`, context, {
      filename: absolute,
    });
    wrapper(module, module.exports, (spec) => {
      let target = resolve(dirname(absolute), spec);
      if (!target.endsWith('.js')) target += '.js';
      return load(target);
    });
    return module.exports;
  };
  load(resolve(directory, page));
  if (!definition) throw new Error(`${page} did not call Page()`);
  const instance = { ...definition, data: JSON.parse(JSON.stringify(definition.data ?? {})), bridge, toasts };
  // Like the container, data is copied as JSON (and so lands in this realm).
  instance.setData = function setData(patch) {
    for (const [path, raw] of Object.entries(patch)) {
      const value = raw === undefined ? undefined : JSON.parse(JSON.stringify(raw));
      const parts = path.split('.');
      let target = this.data;
      for (const part of parts.slice(0, -1)) target = target[part] ??= {};
      target[parts.at(-1)] = value;
    }
  };
  return instance;
}

/** Opens the page with the launch `context` (endpoint, link, locale …). */
export function openPage(instance, context) {
  instance.onLoad({ oih: encodeContext({ apiLevel: 1, plugin: { id: 'p', version: '0' }, match: 'zeroconf', locale: 'en', ports: {}, ...context }) });
  return settle();
}

/** Lets pending promise callbacks run. */
export async function settle(rounds = 30) {
  for (let i = 0; i < rounds; i++) await new Promise((done) => setImmediate(done));
}
