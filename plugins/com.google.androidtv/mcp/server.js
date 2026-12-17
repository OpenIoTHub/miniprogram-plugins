'use strict';

const linkClient = require('../utils/link.js');
const records = require('../utils/libs/records/records.js');
const androidtv = require('../utils/libs/protocols/androidtv/protocol.js');

const REMOTE = 'remote';
const KEYS = [['mac'], ['host']];

function tvHost(endpoint) {
  const txt = endpoint.txt || {};
  const host = txt['ha.host'] || endpoint.remoteHost || '';
  if (host) return host;
  return endpoint.host && endpoint.host !== '127.0.0.1' ? endpoint.host : '';
}

function identityOf(saved) {
  const pub = androidtv.rsaPublicFromCert(saved.cert);
  return { cert: saved.cert, key: saved.key, n: pub.n, e: pub.e };
}

async function withAndroidTv(endpoint, fn) {
  const link = linkClient.of({ link: endpoint.link });
  if (!link.available) throw new Error('Android TV requires an OpenIoTHub link runtime.');
  const host = tvHost(endpoint);
  if (!host) throw new Error('Missing Android TV IP address.');
  const txt = endpoint.txt || {};
  const hints = { host, mac: String(txt.bt || '').toLowerCase() };
  let saved = null;
  const record = await records.find(link, hints, KEYS).catch(() => null);
  if (record) {
    saved = await records
      .deviceValue(link, record, REMOTE, { key: REMOTE, matches: (old) => !!old && old.host === host && old.paired === true })
      .catch(() => null);
  }
  if (!saved) {
    const old = await link.config.get(REMOTE).catch(() => null);
    if (old && old.host === host && old.paired === true) saved = old;
  }
  if (!saved || !saved.cert || !saved.key || !saved.paired) {
    throw new Error('Android TV is not paired yet. Open the Android TV mini program once to complete the PIN pairing on screen.');
  }
  const hub = androidtv.createHub({ link, host, identity: identityOf(saved) });
  try {
    await hub.start();
    const result = await fn(hub);
    await new Promise((r) => setTimeout(r, 150));
    return result;
  } finally {
    hub.close();
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  return withAndroidTv(endpoint, async (hub) => {
    if (name === 'press_key') {
      const key = String(args.key || '').trim();
      hub.press(key);
      return { key: key };
    }
    if (name === 'send_text') {
      const text = String(args.text || '');
      hub.text(text);
      return { sent: text.length };
    }
    if (name === 'open_link') {
      const url = String(args.url || '').trim();
      if (!url) throw new Error('url is required.');
      hub.openLink(url);
      return { url: url };
    }
    throw new Error('Unknown tool "' + name + '".');
  });
}

module.exports = { call };
