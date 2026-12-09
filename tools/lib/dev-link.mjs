// The link (STANDARD.md 4.4) as `npm run dev` provides it: an HTTP/1.1
// service on 127.0.0.1 that hands this computer's network to the mini
// program, the way the app does for a device on the phone's own network. It
// follows the app's link service request by request (openiothub_app
// lib/plugins/miniprogram/link/link.dart with its LanLinkBackend); where the
// two differ, the app is right.
//
//   CONNECT host:port                        tcp       a TCP connection from this computer;
//                                                      with OIH-TLS, a TLS client on it
//   GET /v1/datagram, Upgrade: oih-datagram  datagram  UDP sockets of this computer, broadcast on
//   GET /v1/datagram?listen=<group>:<port>   datagram  this computer joins an IPv4 multicast group;
//                                                      receive only, 101 with OIH-Datagram-Listen
//   POST /v1/mdns {type, timeout}            mdns      an mDNS browse on this computer's networks
//   GET /v1/gateway                          always    {gateway: "", lan: true, network, capabilities}
//   GET|PUT|DELETE /v1/config[/<name>]       always    values of the mini program (dev-link-store.mjs)
//   GET|POST /v1/devices, GET|PUT|DELETE /v1/devices/<id>
//                                            always    device records of the mini program
//   GET /v1/random?n=<1..1024>               always    n bytes from crypto.randomBytes
//   POST /v1/authorize, GET|DELETE /v1/authorize/<id>
//                                            always    a login in this computer's browser
//                                                      (dev-link-authorize.mjs)
//   GET /v1/ble, GET /v1/serial              ble, serial  501: this computer's Bluetooth and
//                                                      serial ports are not handed out
//
// With an InternetBackend the launch is on the cloud route (`via` is
// "cloud"): TCP to the internet only, records of /v1/devices are cloud ones.
// A connection carries one request; after CONNECT and the datagram upgrade it
// is the channel.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';
import { connect, createServer, isIP, isIPv4, isIPv6 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { connect as tlsConnect } from 'node:tls';

import { Bonjour } from 'bonjour-service';

import { DevAuthorizations, MAX_POLL_WAIT_MS, openSystemBrowser, parseAuthorize } from './dev-link-authorize.mjs';
import { isDeviceId, LinkError } from './dev-link-store.mjs';

export { LinkError };

/**
 * The host features of the link, named as in requires.host, as the app lists
 * them in the launch context and in /v1/gateway (link.supports() reads them).
 * The same as the app's: ble and serial are known here but answer 501.
 */
export const LINK_FEATURES = [
  'link-authorize',
  'link-ble',
  'link-cloud',
  'link-datagram-port',
  'link-multicast',
  'link-random',
  'link-serial',
  'link-tls',
];

/** The channels of `permissions.network`, in the order the app lists them. */
export const LINK_CHANNELS = ['tcp', 'datagram', 'ble', 'serial', 'mdns'];

export const MAX_HEAD_BYTES = 8 * 1024;
/** A body: one config value of 32 KiB and its JSON around it. */
export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_CONNECTIONS = 64;
export const REQUEST_TIMEOUT_MS = 10_000;
export const MIN_MDNS_TIMEOUT_MS = 500;
export const MAX_MDNS_TIMEOUT_MS = 10_000;
/** The most bytes one /v1/random hands out. */
export const MAX_RANDOM_BYTES = 1024;
/** Bytes waiting to be written to the mini program; newer datagrams are dropped beyond it. */
export const DATAGRAM_QUEUE_LIMIT = 256 * 1024;
/** The largest payload of a datagram frame: an IPv6 header of 19 bytes and the payload fit in 16 bits. */
export const DATAGRAM_MAX_PAYLOAD = 0xffff - 19;

/** What this computer offers, written like a gateway's capability list (PROTOCOL.md 6.1). */
export const LAN_CAPABILITIES = [
  { id: 'mdns' },
  { id: 'datagram', broadcast: true, multicast: true, bind: true },
  { id: 'multicast' },
];

const CONNECT_TIMEOUT_MS = 10_000;
const MDNS_TYPE = /^_[A-Za-z0-9_-]{1,63}\._(tcp|udp)$/;
const INTEGER = /^[+-]?\d+$/;

const REASONS = {
  101: 'Switching Protocols',
  200: 'OK',
  204: 'No Content',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  408: 'Request Timeout',
  413: 'Payload Too Large',
  426: 'Upgrade Required',
  431: 'Request Header Fields Too Large',
  501: 'Not Implemented',
  502: 'Bad Gateway',
  507: 'Insufficient Storage',
};

/** A primitive the backend does not have; answered with 501. */
export class LinkUnavailableError extends Error {
  constructor(channel) {
    super(`link: ${channel} is not available here`);
    this.channel = channel;
  }
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// ------------------------------------------------------------------ addresses

/** The 4 or 16 bytes of an IP address in text (an IPv6 zone is dropped), or null. */
export function ipBytes(text) {
  const bare = String(text).replace(/%.*$/, '');
  if (isIPv4(bare)) return Uint8Array.from(bare.split('.').map(Number));
  if (!isIPv6(bare)) return null;
  const groups = (part) => {
    if (part === '') return [];
    const out = [];
    for (const item of part.split(':')) {
      if (item.includes('.')) {
        const [a, b, c, d] = item.split('.').map(Number);
        out.push((a << 8) | b, (c << 8) | d);
      } else {
        out.push(parseInt(item, 16));
      }
    }
    return out;
  };
  const halves = bare.split('::');
  const head = groups(halves[0]);
  const tail = halves.length === 2 ? groups(halves[1]) : [];
  const all = [...head, ...new Array(8 - head.length - tail.length).fill(0), ...tail];
  const bytes = new Uint8Array(16);
  all.forEach((group, i) => {
    bytes[2 * i] = group >> 8;
    bytes[2 * i + 1] = group & 0xff;
  });
  const mapped = bytes.subarray(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff;
  return mapped ? bytes.slice(12) : bytes;
}

/** The text of 4 or 16 address bytes. */
export function ipText(bytes) {
  if (bytes.length === 4) return Array.from(bytes).join('.');
  const groups = [];
  for (let i = 0; i < 16; i += 2) groups.push(((bytes[i] << 8) | bytes[i + 1]).toString(16));
  return groups.join(':');
}

const isLinkLocal = (ip) => ip.length === 16 && ip[0] === 0xfe && (ip[1] & 0xc0) === 0x80;

/** The zones of the interfaces with an IPv6 link-local address, loopback left out. */
function linkLocalZones() {
  const zones = [];
  for (const [name, entries] of Object.entries(networkInterfaces())) {
    const entry = (entries ?? []).find(
      (item) => !item.internal && (item.family === 'IPv6' || item.family === 6) && /^fe[89ab]/i.test(item.address),
    );
    if (entry) zones.push(process.platform === 'win32' ? String(entry.scopeid) : name);
  }
  return zones;
}

// ------------------------------------------------------------ datagram frames

/** A frame of PROTOCOL.md 6.4: `[u16 N][family 4 or 6][address][u16 port][payload]`; null when too large. */
export function encodeDatagramFrame(ip, port, data) {
  if (data.length > DATAGRAM_MAX_PAYLOAD) return null;
  const length = 1 + ip.length + 2 + data.length;
  const frame = Buffer.alloc(2 + length);
  frame.writeUInt16BE(length, 0);
  frame[2] = ip.length === 4 ? 4 : 6;
  frame.set(ip, 3);
  frame.writeUInt16BE(port, 3 + ip.length);
  frame.set(data, 5 + ip.length);
  return frame;
}

/**
 * Calls `onPacket({ ip, port, data })` for every whole frame at the start of
 * `buffer` and returns `{ rest }`, the bytes of an incomplete frame, or
 * `{ error }` when a frame is malformed. Unknown address families are skipped.
 */
export function readDatagramFrames(buffer, onPacket) {
  let rest = buffer;
  while (rest.length >= 2) {
    const length = rest.readUInt16BE(0);
    if (length < 1) return { error: 'datagram frame without a body' };
    if (rest.length < 2 + length) break;
    const body = rest.subarray(2, 2 + length);
    rest = rest.subarray(2 + length);
    const size = body[0] === 4 ? 4 : body[0] === 6 ? 16 : -1;
    if (size < 0) continue;
    if (length < 1 + size + 2) return { error: 'datagram frame shorter than its header' };
    onPacket({ ip: body.subarray(1, 1 + size), port: body.readUInt16BE(1 + size), data: body.subarray(3 + size) });
  }
  return { rest };
}

// ------------------------------------------------------------- the backend

function bindUdp(type, port = 0) {
  return new Promise((resolve, reject) => {
    const socket = createSocket(type === 'udp6' ? { type, ipv6Only: true } : { type });
    const fail = (error) => {
      try {
        socket.close();
      } catch {
        // never bound
      }
      reject(error);
    };
    socket.once('error', fail);
    socket.bind(port, () => {
      socket.off('error', fail);
      socket.on('error', () => {});
      resolve(socket);
    });
  });
}

/**
 * One UDP socket per address family. Without `port` each binds a port the
 * system picks. With `port` (1–65535) both bind that port and neither shares
 * it; IPv4 failing to bind rejects, IPv6 failing only leaves the channel
 * without IPv6. IPv4 may send to broadcast addresses; multicast goes out of
 * the default interface. An IPv6 link-local target without a zone is sent on
 * every interface that has a link-local address.
 */
export class UdpDatagramChannel {
  /** Called with `{ ip, port, data }` for every datagram received. */
  onPacket = null;
  /** Called once when the channel closes. */
  onClose = null;
  #v4 = null;
  #v6 = null;
  #closed = false;

  static async open(port = 0) {
    if (port !== 0 && (!Number.isInteger(port) || port < 1 || port > 65535)) {
      throw new LinkError(400, 'port is a local UDP port from 1 to 65535');
    }
    const channel = new UdpDatagramChannel();
    let failure = null;
    for (const type of ['udp4', 'udp6']) {
      try {
        const socket = await bindUdp(type, port);
        if (type === 'udp4') {
          socket.setBroadcast(true);
          channel.#v4 = socket;
        } else {
          channel.#v6 = socket;
        }
        socket.on('message', (data, from) => channel.#received(data, from));
        socket.on('close', () => channel.close());
      } catch (error) {
        if (port !== 0 && type === 'udp4') {
          channel.close();
          throw new LinkError(409, `cannot bind UDP port ${port}: ${error.message}`);
        }
        failure ??= error;
      }
    }
    if (!channel.#v4 && !channel.#v6) throw failure;
    return channel;
  }

  /** The local ports of the two sockets (0 when a family is missing). */
  get ports() {
    return { v4: this.#v4?.address().port ?? 0, v6: this.#v6?.address().port ?? 0 };
  }

  #received(data, from) {
    if (this.#closed || data.length > DATAGRAM_MAX_PAYLOAD) return;
    const ip = ipBytes(from.address);
    if (ip) this.onPacket?.({ ip, port: from.port, data });
  }

  /** Sends one datagram; one that cannot be sent is dropped, as UDP does. */
  send(ip, port, data) {
    const socket = ip.length === 16 ? this.#v6 : this.#v4;
    if (this.#closed || !socket || port < 1 || port > 65535) return;
    const host = ipText(ip);
    const targets = isLinkLocal(ip) ? linkLocalZones().map((zone) => `${host}%${zone}`) : [host];
    for (const target of targets) {
      try {
        socket.send(data, port, target, () => {});
      } catch {
        // the socket is closing
      }
    }
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    for (const socket of [this.#v4, this.#v6]) {
      try {
        socket?.close();
      } catch {
        // already closed
      }
    }
    this.onClose?.();
  }
}

/**
 * `group:port` of `/v1/datagram?listen=`: an IPv4 multicast group (224.0.0.0/4)
 * and a port, or a LinkError 400.
 */
/** `port` of `/v1/datagram?port=`: an integer from 1 to 65535, or a LinkError 400. */
export function localUdpPort(text) {
  const port = typeof text === 'string' && /^[0-9]+$/.test(text) ? Number(text) : NaN;
  if (String(port) !== text || port < 1 || port > 65535) {
    throw new LinkError(400, 'port is a local UDP port from 1 to 65535');
  }
  return port;
}

export function multicastTarget(text) {
  const colon = typeof text === 'string' ? text.lastIndexOf(':') : -1;
  const group = colon < 0 ? '' : text.slice(0, colon);
  const port = colon < 0 ? NaN : INTEGER.test(text.slice(colon + 1)) ? Number(text.slice(colon + 1)) : NaN;
  const first = isIPv4(group) ? Number(group.split('.')[0]) : 0;
  if (first < 224 || first > 239 || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new LinkError(400, 'listen is <IPv4 multicast group>:<port>, such as 224.0.1.187:5683');
  }
  return { group, port };
}

/**
 * Receives what is sent to an IPv4 multicast group on this computer: binds the
 * port (shared with other listeners) and joins the group on every IPv4
 * interface, as the app does on the phone. Receive only.
 */
export class MulticastListener {
  /** Called with `{ ip, port, data }` for every datagram received. */
  onPacket = null;
  /** Called once when the listener closes. */
  onClose = null;
  #socket;
  #closed = false;

  constructor(socket) {
    this.#socket = socket;
    socket.on('message', (data, from) => {
      if (this.#closed || data.length === 0 || data.length > DATAGRAM_MAX_PAYLOAD) return;
      const ip = ipBytes(from.address);
      if (ip) this.onPacket?.({ ip, port: from.port, data });
    });
    socket.on('close', () => this.close());
  }

  /** Rejects with a LinkError 502 that says why when the group cannot be joined. */
  static open(group, port) {
    return new Promise((resolve, reject) => {
      const socket = createSocket({ type: 'udp4', reuseAddr: true });
      const fail = (message) => {
        try {
          socket.close();
        } catch {
          // never bound
        }
        reject(new LinkError(502, message));
      };
      socket.once('error', (error) => fail(`this computer cannot bind UDP port ${port}: ${error.message}`));
      socket.bind(port, () => {
        socket.removeAllListeners('error');
        socket.on('error', () => {});
        let joined = 0;
        let failure = null;
        for (const addresses of Object.values(networkInterfaces())) {
          for (const address of addresses ?? []) {
            if (address.family !== 'IPv4' && address.family !== 4) continue;
            try {
              socket.addMembership(group, address.address);
              joined += 1;
            } catch (error) {
              failure ??= error;
            }
          }
        }
        if (joined === 0) {
          try {
            socket.addMembership(group);
          } catch (error) {
            fail(`this computer cannot join ${group}: ${(failure ?? error).message}`);
            return;
          }
        }
        resolve(new MulticastListener(socket));
      });
    });
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    try {
      this.#socket.close();
    } catch {
      // already closed
    }
    this.onClose?.();
  }
}

/** A service found by bonjour-service, as the gateway's mDNSFind reports it (MDNSResult). */
function mdnsResult(service, type) {
  const suffix = `.${type}.local`;
  const fqdn = typeof service.fqdn === 'string' ? service.fqdn : '';
  const name = fqdn.toLowerCase().endsWith(suffix.toLowerCase())
    ? fqdn.slice(0, fqdn.length - suffix.length)
    : (service.name ?? '');
  const raw = service.rawTxt === undefined ? [] : [].concat(service.rawTxt);
  const text =
    raw.length > 0
      ? raw.map((item) => Buffer.from(item).toString('utf8')).filter((item) => item !== '')
      : Object.entries(service.txt ?? {}).map(([key, value]) => `${key}=${value}`);
  const host = typeof service.host === 'string' ? service.host : '';
  const addresses = service.addresses ?? [];
  return {
    name,
    type,
    domain: 'local',
    hostname: host === '' || host.endsWith('.') ? host : `${host}.`,
    port: service.port ?? 0,
    text,
    ttl: service.ttl ?? 0,
    addripv4: addresses.filter((address) => isIPv4(address)),
    addripv6: addresses.filter((address) => isIPv6(address)),
  };
}

/** Browses `type` (`_name._tcp`) for `timeoutMs` with bonjour-service; [] when it cannot. */
export function browseMdns(type, timeoutMs) {
  const [, name, protocol] = /^_(.+)\._(tcp|udp)$/.exec(type);
  return new Promise((resolve) => {
    let bonjour;
    let browser;
    try {
      bonjour = new Bonjour({}, () => {});
      bonjour.server.mdns.on('error', () => {});
      bonjour.server.mdns.on('warning', () => {});
      browser = bonjour.find({ type: name, protocol });
    } catch {
      resolve([]);
      return;
    }
    setTimeout(() => {
      resolve(browser.services.map((service) => mdnsResult(service, type)));
      try {
        browser.stop();
        bonjour.destroy();
      } catch {
        // the multicast socket never opened
      }
    }, timeoutMs);
  });
}

/** The primitives of this computer's network (the app's LanLinkBackend). */
/**
 * The cloud route (STANDARD.md 4.4): TCP from this computer to addresses on
 * the internet, never to this computer itself; no datagrams and no mDNS.
 */
export class InternetBackend {
  gateway = '';
  lan = false;
  cloud = true;
  #lookup;
  #connect;

  /** `lookup(host)` → [{ address }] and `connect(host, port)` replace the real ones, for tests. */
  constructor({ lookup: resolve = (host) => lookup(host, { all: true }), connect: dial } = {}) {
    this.#lookup = resolve;
    this.#connect = dial ?? ((host, port) => new LanBackend().connectTcp(host, port));
  }

  async capabilities() {
    return [];
  }

  /** Connects to the first resolved address that is not loopback or unspecified; 403 otherwise. */
  async connectTcp(host, port) {
    const name = String(host).toLowerCase();
    if (name === 'localhost' || name.endsWith('.localhost')) {
      throw new LinkError(403, 'the cloud route does not reach this computer itself');
    }
    const addresses = isIP(host) ? [host] : (await this.#lookup(host)).map((entry) => entry.address);
    for (const address of addresses) {
      const bytes = ipBytes(address);
      if (!bytes || isOwnAddress(bytes)) continue;
      return this.#connect(address, port);
    }
    throw new LinkError(
      403,
      addresses.length === 0
        ? `cannot resolve ${host}`
        : `the cloud route does not reach this computer itself (${host})`,
    );
  }

  openDatagram() {
    throw new LinkUnavailableError('datagram');
  }

  browseMdns() {
    throw new LinkUnavailableError('mdns');
  }
}

/** Loopback (127/8, ::1) or unspecified (0.0.0.0, ::). */
function isOwnAddress(bytes) {
  if (bytes.length === 4) return bytes[0] === 127 || bytes.every((byte) => byte === 0);
  const zeros = bytes.subarray(0, 15).every((byte) => byte === 0);
  return zeros && (bytes[15] === 1 || bytes[15] === 0);
}

export class LanBackend {
  gateway = '';
  lan = true;
  #browse;

  /** `mdns(type, timeoutMs)` replaces the browse, for tests. */
  constructor({ mdns = browseMdns } = {}) {
    this.#browse = mdns;
  }

  async capabilities() {
    return structuredClone(LAN_CAPABILITIES);
  }

  /** Resolves with a connected socket of node:net. */
  connectTcp(host, port) {
    return new Promise((resolve, reject) => {
      const socket = connect({ host, port });
      const fail = (error) => {
        clearTimeout(timer);
        socket.destroy();
        reject(error);
      };
      const timer = setTimeout(() => fail(new Error('connection timed out')), CONNECT_TIMEOUT_MS);
      socket.once('error', fail);
      socket.once('connect', () => {
        clearTimeout(timer);
        socket.off('error', fail);
        socket.on('error', () => {});
        resolve(socket);
      });
    });
  }

  openDatagram(port = 0) {
    return UdpDatagramChannel.open(port);
  }

  /** Resolves with a MulticastListener of `group` (IPv4 text) and `port`. */
  listenMulticast(group, port) {
    return MulticastListener.open(group, port);
  }

  browseMdns(type, timeoutMs) {
    return this.#browse(type, timeoutMs);
  }
}

// --------------------------------------------------------------- the service

/** The bytes a connection has sent so far, read up to the request head and body. */
class Incoming {
  #socket;
  #buffer = Buffer.alloc(0);
  #ended = false;
  #wake = null;
  #onData = (chunk) => {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    this.#notify();
  };
  #onEnd = () => {
    this.#ended = true;
    this.#notify();
  };

  constructor(socket) {
    this.#socket = socket;
    socket.on('data', this.#onData);
    socket.on('end', this.#onEnd);
    socket.on('close', this.#onEnd);
  }

  #notify() {
    const wake = this.#wake;
    this.#wake = null;
    wake?.();
  }

  #wait(deadline, error) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#wake = null;
        reject(error);
      }, Math.max(0, deadline - Date.now()));
      this.#wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  /** The request head as latin1 text, without the blank line. */
  async head(deadline) {
    for (;;) {
      const end = this.#buffer.indexOf('\r\n\r\n');
      if (end >= 0) {
        if (end > MAX_HEAD_BYTES) throw new LinkError(431, 'request head too large');
        const head = this.#buffer.subarray(0, end).toString('latin1');
        this.#buffer = this.#buffer.subarray(end + 4);
        return head;
      }
      if (this.#buffer.length > MAX_HEAD_BYTES) throw new LinkError(431, 'request head too large');
      if (this.#ended) throw new LinkError(400, 'connection closed');
      if (Date.now() >= deadline) throw new LinkError(408, 'request head timed out');
      // As in the app, a head that does not arrive in time ends the connection without an answer.
      await this.#wait(deadline, new Error('request head timed out'));
    }
  }

  async exactly(length, deadline) {
    while (this.#buffer.length < length) {
      if (this.#ended) throw new Error('the connection closed in the middle of the body');
      await this.#wait(deadline, new Error('the request body timed out'));
    }
    const out = this.#buffer.subarray(0, length);
    this.#buffer = this.#buffer.subarray(length);
    return out;
  }

  /** Stops reading and returns what came after the head; the socket stays paused. */
  release() {
    this.#socket.pause();
    this.#socket.off('data', this.#onData);
    this.#socket.off('end', this.#onEnd);
    this.#socket.off('close', this.#onEnd);
    const rest = this.#buffer;
    this.#buffer = Buffer.alloc(0);
    return rest;
  }
}

function parseHead(text) {
  const lines = text.split('\r\n');
  const parts = lines[0].split(' ');
  if (parts.length !== 3 || !parts[2].startsWith('HTTP/1.')) throw new LinkError(400, 'bad request line');
  const headers = {};
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(':');
    if (colon <= 0) throw new LinkError(400, 'bad header line');
    headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  return { method: parts[0].toUpperCase(), target: parts[1], headers };
}

/** `host:port` or `[v6]:port` of a CONNECT. */
export function parseAuthority(authority) {
  let host;
  let portText;
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']');
    if (close < 0 || !authority.startsWith(']:', close)) {
      throw new LinkError(400, 'CONNECT target must be host:port');
    }
    host = authority.slice(1, close);
    portText = authority.slice(close + 2);
  } else {
    const colon = authority.lastIndexOf(':');
    if (colon <= 0) throw new LinkError(400, 'CONNECT target must be host:port');
    host = authority.slice(0, colon);
    portText = authority.slice(colon + 1);
  }
  const port = INTEGER.test(portText) ? Number(portText) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 0xffff || host === '') {
    throw new LinkError(400, 'CONNECT target must be host:port');
  }
  return { host, port };
}

// ------------------------------------------------------------- TLS on CONNECT

const TLS_SERVER_NAME = /^[A-Za-z0-9._-]{1,253}$/;
export const TLS_HANDSHAKE_TIMEOUT_MS = 15_000;

function tlsHeaderBase64(headers, name, label) {
  const value = headers[name];
  if (value === undefined) return null;
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length === 0 || bytes.toString('base64').replace(/=+$/, '') !== value.replace(/=+$/, '')) {
    throw new LinkError(400, `${label} is the base64 of a PEM file`);
  }
  return bytes;
}

/** The TLS of a CONNECT (`OIH-TLS: verify | insecure` and its companions), or null. */
export function tlsOptions(headers) {
  const mode = headers['oih-tls'];
  if (mode === undefined) {
    for (const name of ['oih-tls-sni', 'oih-tls-alpn', 'oih-tls-cert', 'oih-tls-key']) {
      if (name in headers) throw new LinkError(400, 'OIH-TLS-* headers need OIH-TLS');
    }
    return null;
  }
  const lower = mode.toLowerCase();
  if (lower !== 'verify' && lower !== 'insecure') throw new LinkError(400, 'OIH-TLS is verify or insecure');
  const serverName = headers['oih-tls-sni'] ?? null;
  if (serverName !== null && !TLS_SERVER_NAME.test(serverName)) throw new LinkError(400, 'OIH-TLS-SNI is a host name');
  const alpn = (headers['oih-tls-alpn'] ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
  if (alpn.some((item) => Buffer.byteLength(item) > 255)) {
    throw new LinkError(400, 'an ALPN protocol is at most 255 bytes');
  }
  const cert = tlsHeaderBase64(headers, 'oih-tls-cert', 'OIH-TLS-Cert');
  const key = tlsHeaderBase64(headers, 'oih-tls-key', 'OIH-TLS-Key');
  if ((cert === null) !== (key === null)) throw new LinkError(400, 'OIH-TLS-Cert and OIH-TLS-Key come together');
  return { verify: lower === 'verify', serverName, alpn, cert, key };
}

/**
 * A TLS client on `socket`. Resolves with { socket, certificate (DER),
 * alpn }; rejects with an Error whose code is `tls_certificate` or
 * `tls_handshake`, or a LinkError 400 when the client certificate is unusable.
 */
export function startTls(socket, host, options) {
  return new Promise((resolve, reject) => {
    const name = options.serverName ?? host;
    let secure;
    try {
      secure = tlsConnect({
        socket,
        servername: isIPv4(name) || isIPv6(name) ? undefined : name,
        host: name,
        rejectUnauthorized: false,
        ALPNProtocols: options.alpn.length > 0 ? options.alpn : undefined,
        cert: options.cert ?? undefined,
        key: options.key ?? undefined,
      });
    } catch (error) {
      reject(new LinkError(400, `the client certificate cannot be used: ${error.message}`));
      return;
    }
    const fail = (code, message) => {
      clearTimeout(timer);
      secure.destroy();
      reject(Object.assign(new Error(message), { code }));
    };
    const timer = setTimeout(() => fail('tls_handshake', 'the TLS handshake timed out'), TLS_HANDSHAKE_TIMEOUT_MS);
    secure.once('error', (error) => fail('tls_handshake', error.message));
    secure.once('secureConnect', () => {
      if (options.verify && !secure.authorized) {
        fail('tls_certificate', `certificate verify failed: ${secure.authorizationError}`);
        return;
      }
      clearTimeout(timer);
      secure.removeAllListeners('error');
      const peer = secure.getPeerCertificate();
      if (!peer || !peer.raw) {
        // as the app: a TLS 200 always carries OIH-TLS-Peer-Certificate
        fail('tls_handshake', 'the server sent no certificate');
        return;
      }
      resolve({ socket: secure, certificate: peer.raw, alpn: secure.alpnProtocol || null });
    });
  });
}

function write(socket, bytes) {
  return new Promise((resolve) => {
    if (socket.destroyed || !socket.writable) {
      resolve();
      return;
    }
    socket.write(bytes, () => resolve());
  });
}

function respond(socket, status, json) {
  const body = json == null ? Buffer.alloc(0) : Buffer.from(JSON.stringify(json), 'utf8');
  return respondBytes(socket, status, body, json == null ? {} : { 'Content-Type': 'application/json; charset=utf-8' });
}

function respondBytes(socket, status, body, headers = {}) {
  let head =
    `HTTP/1.1 ${status} ${REASONS[status] ?? 'Status'}\r\n` +
    'Access-Control-Allow-Origin: *\r\n' +
    'Access-Control-Allow-Headers: Authorization, Content-Type\r\n' +
    'Access-Control-Allow-Methods: GET, PUT, POST, DELETE\r\n' +
    'Connection: close\r\n' +
    `Content-Length: ${body.length}\r\n`;
  for (const [name, value] of Object.entries(headers)) head += `${name}: ${value}\r\n`;
  return write(socket, Buffer.concat([Buffer.from(`${head}\r\n`, 'latin1'), body]));
}

/** Both directions until both sides have closed; an error on one side ends both. */
function join(a, b) {
  return new Promise((resolve) => {
    let closed = 0;
    for (const [from, to] of [
      [a, b],
      [b, a],
    ]) {
      from.pipe(to);
      from.on('error', () => to.destroy());
      from.once('close', () => {
        to.end();
        setTimeout(() => to.destroy(), 1000).unref();
        if (++closed === 2) resolve();
      });
    }
    a.resume();
  });
}

const decoder = new TextDecoder('utf-8', { fatal: true });

/** The link of one `npm run dev` session. */
export class DevLink {
  #server;
  #backend;
  #store;
  #onRequest;
  #authorizations;
  #open = new Set();
  #closed = false;

  /** The token the mini program sends: `Authorization: Bearer <token>`. */
  token;
  /** The id of the mini program: it sees its own config and device records only. */
  pluginId;
  /** The channels it declared in permissions.network, in the order of [LINK_CHANNELS]. */
  network;

  constructor({ server, token, pluginId, network, backend, store, onRequest, authorizations }) {
    this.#server = server;
    this.token = token;
    this.pluginId = pluginId;
    this.network = LINK_CHANNELS.filter((channel) => network.includes(channel));
    this.#backend = backend;
    this.#store = store;
    this.#onRequest = onRequest;
    this.#authorizations = authorizations;
  }

  /**
   * Starts the link on 127.0.0.1 for the mini program `pluginId`. `network`
   * is its permissions.network; `store` a DevAccountStore; `backend` the
   * primitives (this computer's network by default, an InternetBackend for
   * the cloud route). `onRequest(line)` receives one line per request and its
   * status. `openBrowser(url)` opens /v1/authorize logins (this computer's
   * browser by default) and `authorizePollWaitMs` is how long a GET of one
   * waits for its result.
   */
  static async start({
    pluginId,
    network = [],
    store,
    backend = new LanBackend(),
    onRequest,
    openBrowser = openSystemBrowser,
    authorizePollWaitMs = MAX_POLL_WAIT_MS,
  } = {}) {
    const server = createServer();
    const link = new DevLink({
      server,
      token: randomBytes(24).toString('base64url'),
      pluginId,
      network,
      backend,
      store,
      onRequest,
      authorizations: new DevAuthorizations(openBrowser, { pollWaitMs: authorizePollWaitMs }),
    });
    server.on('connection', (socket) => link.#accept(socket));
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    return link;
  }

  get port() {
    return this.#server.address().port;
  }

  get url() {
    return `http://127.0.0.1:${this.port}`;
  }

  /** "cloud" on the cloud route (an InternetBackend), "local" otherwise. */
  get via() {
    return this.#backend.cloud === true ? 'cloud' : 'local';
  }

  /** `link` of the launch context. `device` is the record the mini program was opened from, or ''. */
  launchContext({ device = '' } = {}) {
    return {
      url: this.url,
      token: this.token,
      gateway: this.#backend.gateway,
      lan: this.#backend.lan,
      via: this.via,
      network: [...this.network],
      device,
      features: [...LINK_FEATURES],
    };
  }

  /** Closes the service and everything it connected. */
  async close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#authorizations.close();
    const stopped = new Promise((resolve) => this.#server.close(() => resolve()));
    for (const item of this.#open) {
      if (typeof item.destroy === 'function') item.destroy();
      else item.close();
    }
    this.#open.clear();
    await stopped;
  }

  #track(item) {
    this.#open.add(item);
    const forget = () => this.#open.delete(item);
    if (typeof item.once === 'function') item.once('close', forget);
    return forget;
  }

  #accept(socket) {
    if (this.#closed || this.#open.size >= MAX_CONNECTIONS) {
      socket.destroy();
      return;
    }
    socket.on('error', () => {});
    this.#track(socket);
    this.#serve(socket)
      .catch(() => {})
      .finally(() => {
        if (!socket.destroyed) socket.end(() => socket.destroy());
      });
  }

  #log(request, status) {
    if (!this.#onRequest) return;
    this.#onRequest(request ? `${request.method} ${request.target} ${status}` : `- ${status}`);
  }

  async #serve(socket) {
    const incoming = new Incoming(socket);
    let request;
    try {
      request = parseHead(await incoming.head(Date.now() + REQUEST_TIMEOUT_MS));
    } catch (error) {
      if (error instanceof LinkError) {
        this.#log(null, error.status);
        await respond(socket, error.status, { error: error.message });
      }
      return;
    }
    const reply = (status, json) => {
      this.#log(request, status);
      return respond(socket, status, json);
    };
    try {
      if (request.method === 'OPTIONS') {
        await reply(204, null);
        return;
      }
      if (!this.#authorized(request)) throw new LinkError(401, 'missing or wrong link token');
      if (request.method === 'CONNECT') {
        await this.#connect(socket, incoming, request);
        return;
      }
      let url;
      let segments;
      try {
        url = new URL(request.target, 'http://127.0.0.1');
        segments = url.pathname.split('/').slice(1).map(decodeURIComponent);
      } catch (error) {
        throw new Error(`bad request target: ${error.message}`);
      }
      const path = url.pathname;
      if (path === '/v1/datagram') {
        await this.#datagram(socket, incoming, request, url);
      } else if (path === '/v1/mdns') {
        this.#method(request, ['POST']);
        await this.#mdns(incoming, request, reply);
      } else if (path === '/v1/gateway') {
        this.#method(request, ['GET']);
        await reply(200, {
          gateway: this.#backend.gateway,
          lan: this.#backend.lan,
          via: this.via,
          network: [...this.network],
          features: [...LINK_FEATURES],
          capabilities: await this.#backend.capabilities(),
        });
      } else if (path === '/v1/config' || path.startsWith('/v1/config/')) {
        await this.#config(incoming, request, url, segments, reply);
      } else if (path === '/v1/devices' || path.startsWith('/v1/devices/')) {
        await this.#devices(incoming, request, segments, reply);
      } else if (path === '/v1/authorize' || path.startsWith('/v1/authorize/')) {
        await this.#authorize(incoming, request, segments, reply);
      } else if (path === '/v1/random') {
        this.#method(request, ['GET']);
        const text = url.searchParams.get('n');
        const n = text === null ? 32 : INTEGER.test(text) ? Number(text) : NaN;
        if (!Number.isInteger(n) || n < 1 || n > MAX_RANDOM_BYTES) {
          throw new LinkError(400, 'n must be an integer from 1 to 1024');
        }
        this.#log(request, 200);
        await respondBytes(socket, 200, randomBytes(n), {
          'Content-Type': 'application/octet-stream',
          'Cache-Control': 'no-store',
        });
      } else if (path === '/v1/ble' || path === '/v1/serial') {
        const channel = path.slice(4);
        this.#method(request, ['GET']);
        this.#permit(channel);
        throw new LinkUnavailableError(channel);
      } else {
        throw new LinkError(404, 'no such link resource');
      }
    } catch (error) {
      if (error instanceof LinkError) await reply(error.status, { error: error.message });
      else if (error instanceof LinkUnavailableError) await reply(501, { error: error.message });
      else await reply(502, { error: String(error?.message ?? error) });
    }
  }

  #authorized(request) {
    for (const name of ['authorization', 'proxy-authorization']) {
      const value = request.headers[name];
      if (value?.startsWith('Bearer ') && this.#sameToken(value.slice(7).trim())) return true;
    }
    return false;
  }

  #sameToken(given) {
    const a = Buffer.from(given, 'utf8');
    const b = Buffer.from(this.token, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
  }

  #permit(channel) {
    if (!this.network.includes(channel)) {
      throw new LinkError(403, `the mini program did not declare "${channel}" in permissions.network`);
    }
  }

  #method(request, allowed) {
    if (!allowed.includes(request.method)) throw new LinkError(405, 'method not allowed');
  }

  async #jsonBody(incoming, request) {
    const header = request.headers['content-length'] ?? '0';
    const length = INTEGER.test(header) ? Number(header) : NaN;
    if (!Number.isSafeInteger(length) || length < 0) throw new LinkError(400, 'bad Content-Length');
    if (length > MAX_BODY_BYTES) throw new LinkError(413, 'request body too large');
    if (length === 0) return null;
    const body = await incoming.exactly(length, Date.now() + REQUEST_TIMEOUT_MS);
    try {
      return JSON.parse(decoder.decode(body));
    } catch {
      throw new LinkError(400, 'request body is not JSON');
    }
  }

  async #connect(socket, incoming, request) {
    this.#permit('tcp');
    const target = parseAuthority(request.target);
    const options = tlsOptions(request.headers);
    let remote;
    try {
      remote = await this.#backend.connectTcp(target.host, target.port);
    } catch (error) {
      if (error instanceof LinkUnavailableError || error instanceof LinkError) throw error;
      throw new LinkError(502, `cannot reach ${request.target}: ${error?.message ?? error}`);
    }
    remote.on('error', () => {});
    this.#track(remote);
    if (this.#closed) {
      remote.destroy();
      return;
    }
    let extra = '';
    if (options) {
      let session;
      try {
        session = await startTls(remote, target.host, options);
      } catch (error) {
        remote.destroy();
        if (error instanceof LinkError) throw error;
        this.#log(request, 502);
        await respond(socket, 502, { error: `tls: ${error.message}`, code: error.code });
        return;
      }
      remote = session.socket;
      remote.on('error', () => {});
      this.#track(remote);
      extra += `OIH-TLS-Peer-Certificate: ${session.certificate.toString('base64')}\r\n`;
      if (session.alpn) extra += `OIH-TLS-ALPN: ${session.alpn}\r\n`;
    }
    const rest = incoming.release();
    this.#log(request, 200);
    await write(socket, Buffer.from(`HTTP/1.1 200 Connection Established\r\n${extra}\r\n`, 'latin1'));
    if (rest.length > 0) remote.write(rest);
    await join(socket, remote);
  }

  async #datagram(socket, incoming, request, url) {
    this.#method(request, ['GET']);
    this.#permit('datagram');
    if ((request.headers.upgrade ?? '').toLowerCase() !== 'oih-datagram') {
      throw new LinkError(426, 'use Upgrade: oih-datagram');
    }
    const listen = url.searchParams.get('listen');
    const portText = url.searchParams.get('port');
    if (listen !== null && portText !== null) throw new LinkError(400, 'give listen or port, not both');
    const target = listen === null ? null : multicastTarget(listen);
    if (target && typeof this.#backend.listenMulticast !== 'function') throw new LinkUnavailableError('multicast');
    const port = portText === null ? 0 : localUdpPort(portText);
    const channel = target
      ? await this.#backend.listenMulticast(target.group, target.port)
      : await this.#backend.openDatagram(port);
    const forget = this.#track(channel);
    try {
      let buffer = incoming.release();
      this.#log(request, 101);
      const head =
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: oih-datagram\r\nConnection: Upgrade\r\n' +
        (target ? `OIH-Datagram-Listen: ${target.group}:${target.port}\r\n` : '') +
        (port ? `OIH-Datagram-Port: ${port}\r\n` : '') +
        '\r\n';
      await write(socket, Buffer.from(head, 'latin1'));
      channel.onPacket = ({ ip, port, data }) => {
        const frame = encodeDatagramFrame(ip, port, data);
        if (!frame || socket.destroyed || socket.writableLength + frame.length > DATAGRAM_QUEUE_LIMIT) return;
        socket.write(frame);
      };
      channel.onClose = () => socket.destroy();
      await new Promise((resolve) => {
        const take = () => {
          const { rest, error } = readDatagramFrames(buffer, (packet) => {
            // a listener only receives: frames from the mini program are dropped
            if (!target) channel.send(packet.ip, packet.port, packet.data);
          });
          if (error) {
            socket.destroy();
            return;
          }
          buffer = Buffer.from(rest);
        };
        socket.on('data', (chunk) => {
          buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
          take();
        });
        socket.once('close', resolve);
        if (socket.destroyed) resolve();
        take();
        socket.resume();
      });
    } finally {
      forget();
      channel.close();
    }
  }

  async #mdns(incoming, request, reply) {
    this.#permit('mdns');
    const body = await this.#jsonBody(incoming, request);
    if (!isObject(body)) throw new LinkError(400, 'body must be {"type": …}');
    if (typeof body.type !== 'string' || !MDNS_TYPE.test(body.type)) {
      throw new LinkError(400, 'type must look like _name._tcp');
    }
    let timeout = typeof body.timeout === 'number' ? Math.trunc(body.timeout) : 3000;
    timeout = Math.min(MAX_MDNS_TIMEOUT_MS, Math.max(MIN_MDNS_TIMEOUT_MS, timeout));
    const services = await this.#backend.browseMdns(body.type, timeout);
    await reply(200, { services });
  }

  async #config(incoming, request, url, segments, reply) {
    const store = this.#store;
    if (!store) throw new LinkError(501, 'config storage is not available');
    const device = url.searchParams.get('device');
    if (segments.length > 3) throw new LinkError(404, 'no such link resource');
    const name = segments.length === 3 ? segments[2] : null;
    if (name === null) {
      this.#method(request, ['GET']);
      await reply(200, { values: await store.configAll(this.pluginId, device) });
      return;
    }
    switch (request.method) {
      case 'GET': {
        const { found, value } = await store.configGet(this.pluginId, name, device);
        if (!found) throw new LinkError(404, 'no such config key');
        await reply(200, { value });
        return;
      }
      case 'PUT': {
        const body = await this.#jsonBody(incoming, request);
        if (!isObject(body) || !Object.hasOwn(body, 'value')) {
          throw new LinkError(400, 'body must be {"value": …}');
        }
        await store.configSet(this.pluginId, name, body.value, device);
        await reply(204, null);
        return;
      }
      case 'DELETE':
        await store.configRemove(this.pluginId, name, device);
        await reply(204, null);
        return;
      default:
        throw new LinkError(405, 'method not allowed');
    }
  }

  async #devices(incoming, request, segments, reply) {
    const store = this.#store;
    if (!store) throw new LinkError(501, 'device records are not available');
    if (segments.length > 3 || (segments.length === 3 && segments[2] === '')) {
      throw new LinkError(404, 'no such link resource');
    }
    if (segments.length === 2) {
      this.#method(request, ['GET', 'POST']);
      if (request.method === 'GET') {
        await reply(200, { devices: await store.devicesList(this.pluginId) });
      } else {
        const body = await this.#jsonBody(incoming, request);
        const device = await store.devicesAdd(this.pluginId, this.#backend.gateway, body, {
          cloud: this.via === 'cloud',
        });
        await reply(200, { device });
      }
      return;
    }
    const id = segments[2];
    if (!isDeviceId(id)) throw new LinkError(400, 'a device id has 1 to 64 letters, digits, "_" or "-"');
    switch (request.method) {
      case 'GET':
        await reply(200, { device: await store.devicesGet(this.pluginId, id) });
        return;
      case 'PUT': {
        const body = await this.#jsonBody(incoming, request);
        await reply(200, { device: await store.devicesUpdate(this.pluginId, id, body) });
        return;
      }
      case 'DELETE':
        await store.devicesRemove(this.pluginId, id);
        await reply(200, {});
        return;
      default:
        throw new LinkError(405, 'method not allowed');
    }
  }

  async #authorize(incoming, request, segments, reply) {
    if (segments.length === 2) {
      this.#method(request, ['POST']);
      const started = await this.#authorizations.start(parseAuthorize(await this.#jsonBody(incoming, request)));
      await reply(200, started);
      return;
    }
    if (segments.length !== 3 || segments[2] === '') throw new LinkError(404, 'no such link resource');
    const id = segments[2];
    switch (request.method) {
      case 'GET': {
        const state = await this.#authorizations.poll(id);
        if (!state) throw new LinkError(404, 'no such authorization');
        await reply(200, state);
        return;
      }
      case 'DELETE':
        if (!this.#authorizations.cancel(id)) throw new LinkError(404, 'no such authorization');
        await reply(200, {});
        return;
      default:
        throw new LinkError(405, 'method not allowed');
    }
  }
}
