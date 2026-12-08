// The shared language table and oih.localize.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';

import { encodeContext } from '../tools/lib/context.mjs';

const LANGS = [
  'ar', 'bg', 'bn', 'ca', 'cs', 'da', 'de', 'el', 'es', 'fi', 'fil', 'fr',
  'he', 'hi', 'hr', 'hu', 'id', 'it', 'ja', 'ko', 'ms', 'nb', 'nl', 'pl',
  'pt', 'ro', 'ru', 'sk', 'sv', 'th', 'tr', 'uk', 'vi', 'zh-Hant',
];

function loadCjs(url, requireImpl) {
  const module = { exports: {} };
  vm.runInNewContext(
    readFileSync(url, 'utf8'),
    { module, exports: module.exports, require: requireImpl, console },
    { filename: url.pathname },
  );
  return module.exports;
}

const catalog = loadCjs(new URL('../sdk/i18n.js', import.meta.url), () => {
  throw new Error('catalog has no imports');
});
const oih = loadCjs(new URL('../sdk/oih.js', import.meta.url), (spec) => {
  if (spec === './i18n.js') return catalog;
  throw new Error(spec);
});

function context(locale) {
  return {
    apiLevel: 2,
    plugin: { id: 'com.example.devices.plug', version: '1.0.0' },
    match: 'txt',
    endpoint: {
      id: 'plug-1',
      name: 'Plug',
      model: 'com.example.devices.plug',
      origin: 'lan',
      protocol: 'tcp',
      host: '127.0.0.1',
      port: 80,
    },
    app: { name: 'openiothub', version: '1.0.0', platform: 'dev', locale },
  };
}

test('every catalog entry has the app languages and keeps placeholders', () => {
  const tokens = /\{[a-zA-Z0-9_]+\}/g;
  assert.ok(Object.keys(catalog).length > 100);
  for (const [english, entry] of Object.entries(catalog)) {
    assert.equal(typeof entry.zh, 'string', english);
    for (const code of LANGS) assert.equal(typeof entry[code], 'string', `${english} ${code}`);
    const want = english.match(tokens) ?? [];
    for (const [code, text] of Object.entries(entry)) {
      assert.deepEqual(text.match(tokens) ?? [], want, `${english} ${code}`);
    }
  }
});

test('localize prefers the call site, then traditional Chinese, then the catalog', () => {
  oih.init({ query: { oih: encodeContext(context('ja')) } });
  assert.equal(oih.localize({ en: 'Retry', zh: '重试' }), '再試行');
  oih.init({ query: { oih: encodeContext(context('zh-Hant')) } });
  assert.equal(oih.localize({ en: 'Retry', zh: '重试' }), '重試');
  oih.init({ query: { oih: encodeContext(context('zh-CN')) } });
  assert.equal(oih.localize({ en: 'Retry', zh: '重试' }), '重试');
  oih.init({ query: { oih: encodeContext(context('fr')) } });
  assert.equal(oih.localize({ en: 'Retry', zh: '重试', fr: 'Encore' }), 'Encore');
  oih.init({ query: { oih: encodeContext(context('sw')) } });
  assert.equal(oih.localize({ en: 'Retry', zh: '重试' }), 'Retry');
  assert.equal(oih.localize({ en: 'SSH' }), 'SSH');
});
