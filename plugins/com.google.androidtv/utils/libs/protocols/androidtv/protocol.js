// Android TV Remote v2. Pairing is the Polo outer message on TLS port 6467:
// the TV shows 6 hex digits, and the secret is SHA-256 of the two RSA keys
// and the last four digits. Keys go out as RemoteKeyInject on TLS port 6466.
// Both streams are a 4-byte big-endian length plus one protobuf message.
// Written from the public protocol. No client library is copied.

'use strict';

var crypto = require('../../crypto/index.js');
var net = require('../../net/index.js');
var cert = require('./cert.js');

var OFFER = 622;
var SHORT = 3;
var KEYS = {
  power: 26,
  up: 19,
  down: 20,
  left: 21,
  right: 22,
  ok: 23,
  back: 4,
  home: 3,
  volume_up: 24,
  volume_down: 25,
  play: 85,
};

function AtvError(code, message) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  return error;
}

function concat(parts) {
  return crypto.bytes.concat(parts);
}

function writeVarint(out, value) {
  var rest = value >>> 0;
  while (rest > 127) {
    out.push((rest & 0x7f) | 0x80);
    rest >>>= 7;
  }
  out.push(rest);
}

function writeBytes(out, field, data) {
  writeVarint(out, (field << 3) | 2);
  writeVarint(out, data.length);
  for (var i = 0; i < data.length; i++) out.push(data[i]);
}

function writeString(out, field, text) {
  writeBytes(out, field, crypto.bytes.fromText(text));
}

function writeVarintField(out, field, value) {
  writeVarint(out, field << 3);
  writeVarint(out, value);
}

function frame(body) {
  var out = new Uint8Array(4 + body.length);
  out[0] = (body.length >>> 24) & 0xff;
  out[1] = (body.length >>> 16) & 0xff;
  out[2] = (body.length >>> 8) & 0xff;
  out[3] = body.length & 0xff;
  out.set(body, 4);
  return out;
}

function readVarint(data, cursor) {
  var value = 0;
  var shift = 0;
  var byte = 0;
  do {
    if (cursor.index >= data.length) throw AtvError('protocol', 'a field is cut off');
    byte = data[cursor.index++];
    value += (byte & 0x7f) * Math.pow(2, shift);
    shift += 7;
    if (shift > 70) throw AtvError('protocol', 'a varint is too long');
  } while (byte >= 0x80);
  return value;
}

/** Field number → value. A varint is a number; a length-delimited field is bytes. Repeated fields are arrays. */
function decode(data) {
  var fields = {};
  var cursor = { index: 0 };
  while (cursor.index < data.length) {
    var tag = readVarint(data, cursor);
    var field = tag >>> 3;
    var wire = tag & 7;
    var value;
    if (wire === 0) value = readVarint(data, cursor);
    else if (wire === 2) {
      var length = readVarint(data, cursor);
      if (cursor.index + length > data.length) throw AtvError('protocol', 'a field is cut off');
      value = data.subarray(cursor.index, cursor.index + length);
      cursor.index += length;
    } else throw AtvError('protocol', 'a field has wire type ' + wire);
    if (Object.prototype.hasOwnProperty.call(fields, field)) {
      if (!Array.isArray(fields[field])) fields[field] = [fields[field]];
      fields[field].push(value);
    } else fields[field] = value;
  }
  return fields;
}

function take(state, chunk) {
  var extra = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
  state.rest = state.rest && state.rest.length ? concat([state.rest, extra]) : extra;
  var messages = [];
  while (state.rest.length >= 4) {
    var length = ((state.rest[0] << 24) | (state.rest[1] << 16) | (state.rest[2] << 8) | state.rest[3]) >>> 0;
    if (length > 1048576) throw AtvError('protocol', 'a frame is larger than 1 MiB');
    if (state.rest.length < 4 + length) break;
    messages.push(decode(state.rest.subarray(4, 4 + length)));
    state.rest = state.rest.subarray(4 + length);
  }
  return messages;
}

function outer(body) {
  var out = [];
  writeVarintField(out, 1, 2);
  writeVarintField(out, 2, 200);
  for (var i = 0; i < body.length; i++) out.push(body[i]);
  return new Uint8Array(out);
}

function encoding() {
  var out = [];
  writeVarintField(out, 1, 3);
  writeVarintField(out, 2, 6);
  return new Uint8Array(out);
}

function pairingRequest(clientName) {
  var request = [];
  writeString(request, 1, 'atvremote');
  writeString(request, 2, clientName || 'OpenIoTHub');
  var body = [];
  writeBytes(body, 10, new Uint8Array(request));
  return outer(body);
}

function pairingOptions() {
  var options = [];
  writeBytes(options, 1, encoding());
  writeVarintField(options, 3, 1);
  var body = [];
  writeBytes(body, 20, new Uint8Array(options));
  return outer(body);
}

function pairingConfiguration() {
  var configuration = [];
  writeBytes(configuration, 1, encoding());
  writeVarintField(configuration, 2, 1);
  var body = [];
  writeBytes(body, 30, new Uint8Array(configuration));
  return outer(body);
}

function secretMessage(secret) {
  var inner = [];
  writeBytes(inner, 1, secret);
  var body = [];
  writeBytes(body, 40, new Uint8Array(inner));
  return outer(body);
}

function minimalBytes(value) {
  if (value.toString(16) === '0') return new Uint8Array([0]);
  var hex = value.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  return crypto.bytes.fromHex(hex);
}

/**
 * The 32-byte secret for a 6-digit hex code, or throws `bad_code` when the
 * first byte does not match. `n` and `e` are BigInts.
 */
function pairingSecret(clientN, clientE, serverN, serverE, code) {
  var pin = String(code || '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(pin)) throw AtvError('bad_code', 'the code is 6 hex digits');
  var hash = crypto.sha256(concat([
    minimalBytes(clientN),
    minimalBytes(clientE),
    minimalBytes(serverN),
    minimalBytes(serverE),
    crypto.bytes.fromHex(pin.slice(2)),
  ]));
  if (hash[0] !== parseInt(pin.slice(0, 2), 16)) throw AtvError('bad_code', 'that code does not match this TV');
  return hash;
}

function configureReply(deviceCode) {
  var features = (deviceCode & OFFER) >>> 0;
  if (!features) features = OFFER;
  var info = [];
  writeVarintField(info, 3, 1);
  writeString(info, 4, '1');
  writeString(info, 5, 'atvremote');
  writeString(info, 6, '1.0.0');
  var cfg = [];
  writeVarintField(cfg, 1, features);
  writeBytes(cfg, 2, new Uint8Array(info));
  var out = [];
  writeBytes(out, 1, new Uint8Array(cfg));
  return { features: features, body: new Uint8Array(out) };
}

function setActive(features) {
  var inner = [];
  writeVarintField(inner, 1, features);
  var out = [];
  writeBytes(out, 2, new Uint8Array(inner));
  return new Uint8Array(out);
}

function pingResponse(val1) {
  var inner = [];
  writeVarintField(inner, 1, val1);
  var out = [];
  writeBytes(out, 9, new Uint8Array(inner));
  return new Uint8Array(out);
}

/** What the TV sends when a text field is focused: counters live here, not in the batch echo. */
function imeFocus(imeCounter, fieldCounter) {
  var app = [];
  writeVarintField(app, 1, imeCounter >>> 0);
  var status = [];
  writeVarintField(status, 1, fieldCounter >>> 0);
  var inject = [];
  writeBytes(inject, 1, new Uint8Array(app));
  writeBytes(inject, 2, new Uint8Array(status));
  var out = [];
  writeBytes(out, 20, new Uint8Array(inject));
  return new Uint8Array(out);
}

/** What the TV sends to show the keyboard. Only the field counter is in this message. */
function imeShow(fieldCounter) {
  var status = [];
  writeVarintField(status, 1, fieldCounter >>> 0);
  var show = [];
  writeBytes(show, 2, new Uint8Array(status));
  var out = [];
  writeBytes(out, 22, new Uint8Array(show));
  return new Uint8Array(out);
}

/**
 * RemoteImeBatchEdit. `start` and `end` are the cursor after the text.
 * Counters must be the ones from [imeFocus], not from an earlier batch echo.
 */
function textEdit(text, imeCounter, fieldCounter) {
  var value = String(text || '');
  var cursor = Array.from(value).length;
  var object = [];
  writeVarintField(object, 1, cursor);
  writeVarintField(object, 2, cursor);
  writeString(object, 3, value);
  var edit = [];
  writeVarintField(edit, 1, 1);
  writeBytes(edit, 2, new Uint8Array(object));
  var batch = [];
  writeVarintField(batch, 1, (imeCounter || 0) >>> 0);
  writeVarintField(batch, 2, (fieldCounter || 0) >>> 0);
  writeBytes(batch, 3, new Uint8Array(edit));
  var out = [];
  writeBytes(out, 21, new Uint8Array(batch));
  return new Uint8Array(out);
}

/** RemoteAppLinkLaunchRequest. `url` is the link the TV should open. */
function appLink(url) {
  var text = String(url || '').trim();
  if (!text) throw AtvError('invalid', 'the link is empty');
  var inner = [];
  writeString(inner, 1, text);
  var out = [];
  writeBytes(out, 90, new Uint8Array(inner));
  return new Uint8Array(out);
}

function noteIme(session, fields) {
  if (fields[20]) {
    var inject = decode(fields[20]);
    if (inject[1]) {
      var app = decode(inject[1]);
      if (typeof app[1] === 'number') session.imeCounter = app[1];
    }
    if (inject[2]) {
      var status = decode(inject[2]);
      if (typeof status[1] === 'number') session.fieldCounter = status[1];
    }
  }
  if (fields[22]) {
    var show = decode(fields[22]);
    if (show[2]) {
      var shown = decode(show[2]);
      if (typeof shown[1] === 'number') session.fieldCounter = shown[1];
    }
  }
}

function keyInject(name) {
  var code = KEYS[name];
  if (!code) throw AtvError('not_supported', name + ' is not a key');
  var inner = [];
  writeVarintField(inner, 1, code);
  writeVarintField(inner, 2, SHORT);
  var out = [];
  writeBytes(out, 10, new Uint8Array(inner));
  return new Uint8Array(out);
}

function Session(link, host, identity) {
  this.link = link;
  this.host = host;
  this.identity = identity;
  this.connection = null;
  this.stream = { rest: new Uint8Array(0) };
  this.mode = null;
  this.features = OFFER;
  this.server = null;
  this.pending = null;
  this.onReady = null;
  this.onRemoteError = null;
  this.imeCounter = 0;
  this.fieldCounter = 0;
}

Session.prototype.tls = function () {
  return { mode: 'insecure', cert: this.identity.cert, key: this.identity.key };
};

Session.prototype.sendBody = function (body) {
  if (this.connection) this.connection.write(frame(body));
};

Session.prototype.settle = function (error, value) {
  var pending = this.pending;
  this.pending = null;
  if (pending) {
    clearTimeout(pending.timer);
    if (error) pending.reject(error);
    else pending.resolve(value);
  }
  if (error && !this.ready && typeof this.onRemoteError === 'function') {
    this.onRemoteError(error);
  }
};

Session.prototype.waitFor = function (kind) {
  var self = this;
  this.settle(AtvError('cancelled', 'the previous step was replaced'));
  return new Promise(function (resolve, reject) {
    self.pending = {
      kind: kind,
      resolve: resolve,
      reject: reject,
      timer: setTimeout(function () {
        self.pending = null;
        reject(AtvError('timeout', 'the TV did not answer'));
      }, 20000),
    };
  });
};

Session.prototype.feed = function (chunk) {
  var messages = take(this.stream, chunk);
  for (var i = 0; i < messages.length; i++) this.handle(messages[i]);
};

Session.prototype.handle = function (fields) {
  if (this.mode === 'pair') this.onPair(fields);
  else this.onRemote(fields);
};

Session.prototype.onPair = function (fields) {
  var status = fields[2];
  if (typeof status === 'number' && status !== 200) {
    this.settle(AtvError('refused', 'the TV refused pairing (' + status + ')'));
    return;
  }
  if (fields[11]) this.sendBody(pairingOptions());
  else if (fields[20]) this.sendBody(pairingConfiguration());
  else if (fields[31] !== undefined) this.settle(null, true);
  else if (fields[41] !== undefined) this.settle(null, true);
};

Session.prototype.onRemote = function (fields) {
  noteIme(this, fields);
  if (fields[3]) {
    this.settle(AtvError('refused', 'the TV rejected the remote'));
    return;
  }
  if (fields[1]) {
    var nested = decode(fields[1]);
    var reply = configureReply(typeof nested[1] === 'number' ? nested[1] : 0);
    this.features = reply.features;
    this.sendBody(reply.body);
    this.markReady();
    return;
  }
  if (fields[2]) {
    var active = decode(fields[2]);
    if (typeof active[1] === 'number') this.features = active[1];
    this.sendBody(setActive(this.features));
    return;
  }
  if (fields[8]) {
    var ping = decode(fields[8]);
    this.sendBody(pingResponse(typeof ping[1] === 'number' ? ping[1] : 0));
    return;
  }
  if (fields[40] !== undefined) this.markReady();
};

Session.prototype.markReady = function () {
  if (this.ready) return;
  this.ready = true;
  if (typeof this.onReady === 'function') this.onReady();
};

Session.prototype.connect = function (port) {
  var self = this;
  if (this.connection) this.close();
  this.stream = { rest: new Uint8Array(0) };
  var task = net.connect(this.link, this.host, port, { tls: this.tls(), timeout: 10000 });
  this.connection = task;
  task.on('data', function (chunk) {
    try {
      self.feed(chunk);
    } catch (error) {
      self.settle(error);
    }
  });
  task.on('close', function (info) {
    if (self.connection !== task) return;
    self.connection = null;
    if (info && info.error) self.settle(info.error);
    else if (self.mode === 'remote' && !self.ready) self.settle(AtvError('closed', 'the connection closed'));
  });
  return task.opened().then(function () {
    var peer = task.tls && task.tls.peerCertificate;
    if (!peer) throw AtvError('protocol', 'the TV sent no certificate');
    self.server = cert.rsaPublicFromCert(peer instanceof Uint8Array ? peer : new Uint8Array(peer));
    return self.server;
  });
};

/** Resolves when the TV is showing the code. */
Session.prototype.startPairing = function () {
  var self = this;
  this.mode = 'pair';
  return this.connect(6467).then(function () {
    var waiting = self.waitFor('code');
    self.sendBody(pairingRequest('OpenIoTHub'));
    return waiting;
  });
};

/** Sends the code the TV is showing. Resolves when the TV accepts it. */
Session.prototype.finishPairing = function (code) {
  var secret = pairingSecret(this.identity.n, this.identity.e, this.server.n, this.server.e, code);
  var waiting = this.waitFor('secret');
  this.sendBody(secretMessage(secret));
  var self = this;
  return waiting.then(function () {
    self.close();
    return true;
  });
};

Session.prototype.startRemote = function () {
  var self = this;
  this.close();
  this.mode = 'remote';
  this.ready = false;
  return new Promise(function (resolve, reject) {
    var settled = false;
    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      self.onReady = null;
      self.onRemoteError = null;
      if (error) reject(error);
      else resolve();
    }
    var timer = setTimeout(function () {
      finish(AtvError('timeout', 'the TV did not start the remote'));
    }, 10000);
    self.onReady = function () {
      finish(null);
    };
    self.onRemoteError = function (error) {
      finish(error);
    };
    self.connect(6466).then(
      function () {},
      function (error) {
        finish(error);
      }
    );
  });
};

Session.prototype.press = function (name) {
  this.sendBody(keyInject(name));
};

Session.prototype.text = function (text) {
  this.sendBody(textEdit(text, this.imeCounter, this.fieldCounter));
};

Session.prototype.openLink = function (url) {
  this.sendBody(appLink(url));
};

Session.prototype.close = function () {
  var task = this.connection;
  this.connection = null;
  if (task) task.close();
  this.settle(AtvError('closed', 'the connection closed'));
};

function Hub(options) {
  this.link = options.link;
  this.host = options.host;
  this.identity = options.identity;
  this.session = new Session(options.link, options.host, options.identity);
}

Hub.prototype.pair = function () {
  return this.session.startPairing();
};

Hub.prototype.finish = function (code) {
  return this.session.finishPairing(code);
};

Hub.prototype.start = function () {
  if (this.session) this.session.close();
  this.session = new Session(this.link, this.host, this.identity);
  return this.session.startRemote();
};

Hub.prototype.press = function (name) {
  this.session.press(name);
};

Hub.prototype.text = function (text) {
  this.session.text(text);
};

Hub.prototype.openLink = function (url) {
  this.session.openLink(url);
};

Hub.prototype.close = function () {
  this.session.close();
};

function createHub(options) {
  return new Hub(options);
}

module.exports = {
  KEYS: KEYS,
  OFFER: OFFER,
  decode: decode,
  frame: frame,
  take: take,
  pairingRequest: pairingRequest,
  pairingOptions: pairingOptions,
  pairingConfiguration: pairingConfiguration,
  secretMessage: secretMessage,
  pairingSecret: pairingSecret,
  configureReply: configureReply,
  keyInject: keyInject,
  imeFocus: imeFocus,
  imeShow: imeShow,
  textEdit: textEdit,
  appLink: appLink,
  pingResponse: pingResponse,
  Session: Session,
  createHub: createHub,
  createIdentity: cert.createIdentity,
  rsaPublicFromCert: cert.rsaPublicFromCert,
  AtvError: AtvError,
};
