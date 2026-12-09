// Fakes for the libs/protocols/mqtt tests: the library loaded as a mini
// program loads it, an in-process MQTT 3.1.1 broker behind a fake link, a
// link over node:net for a real broker, and a client for the discovery tests.

import net from 'node:net';

import { requireLibrary } from '../../../tools/lib/libs.mjs';

export function loadMqtt(globals = {}) {
  const mqtt = requireLibrary('protocols/mqtt/index.js', globals);
  const bytes = requireLibrary('bytes/bytes.js');
  const entities = requireLibrary('entities/index.js');
  return { mqtt, bytes, entities };
}

/** Values made in the library's context, as plain values of this one (for deepEqual). */
export const plain = (value) => JSON.parse(JSON.stringify(value));

export const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls `check()` until it is truthy, or fails after `ms`. */
export async function until(check, ms = 2000, what = 'condition') {
  const start = Date.now();
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() - start > ms) throw new Error('timed out waiting for ' + what);
    await tick(5);
  }
}

/**
 * A broker in this process. Options: `returnCode` of CONNACK (0), `granted`
 * (a function filter → qos, default the asked qos), `ackPublish` (true: send
 * PUBACK for QoS 1), `sessionPresent` (false). `received` lists every packet
 * from the clients; `connections` the open ones. With `tls` asked of the
 * socket: `tlsResult` is what onConnect gets (default a certificate),
 * `tlsResult = null` acts as sdk/link.js does on a 200 without the peer
 * certificate (`unsupported`, nothing sent), and `tlsError` ({ code, errMsg })
 * is a failed handshake.
 */
export class FakeBroker {
  constructor(packet, options = {}) {
    this.packet = packet;
    this.options = { returnCode: 0, ackPublish: true, sessionPresent: false, ...options };
    this.received = [];
    this.connections = [];
    this.retained = new Map();
    this.connects = 0;
  }

  /** A socket shaped like the link's tcp(): what the fake link hands to libs/net. */
  socket(host, port, options) {
    const broker = this;
    const listeners = { connect: [], message: [], error: [], close: [] };
    const emit = (name, value) => listeners[name].slice().forEach((listener) => listener(value));
    const conn = {
      host,
      port,
      options,
      reader: new this.packet.Reader(),
      subscriptions: new Map(),
      open: false,
      clientId: null,
      send(packet) {
        if (!conn.open) return;
        const data = broker.packet.encode(packet);
        // Queued while open. kill() in the same turn clears `open` before this
        // timer; the frame must still arrive, or a refused CONNACK is lost and
        // the client retries forever.
        const message = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
        setTimeout(() => emit('message', { message }), 0);
      },
      kill() {
        if (!conn.open) return;
        conn.open = false;
        broker.connections = broker.connections.filter((item) => item !== conn);
        setTimeout(() => emit('close', {}), 0);
      },
    };
    setTimeout(() => {
      if (broker.refuseTcp) {
        emit('error', { errMsg: 'connection refused', code: 'unreachable' });
        emit('close', {});
        return;
      }
      if (options && options.tls && (broker.tlsResult === null || broker.tlsError)) {
        emit('error', broker.tlsError || { errMsg: 'this app cannot make TLS connections; update the OpenIoTHub app', code: 'unsupported' });
        emit('close', {});
        return;
      }
      conn.open = true;
      broker.connections.push(conn);
      emit('connect', options && options.tls ? { tls: broker.tlsResult === undefined ? { peerCertificate: new ArrayBuffer(4), alpn: null } : broker.tlsResult } : {});
    }, 0);
    return {
      onConnect: (listener) => listeners.connect.push(listener),
      onMessage: (listener) => listeners.message.push(listener),
      onError: (listener) => listeners.error.push(listener),
      onClose: (listener) => listeners.close.push(listener),
      write(data) {
        const chunk = new Uint8Array(data instanceof ArrayBuffer ? data : data.buffer ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : data);
        broker.writes = (broker.writes || 0) + chunk.length;
        if (!conn.open) return;
        for (const packet of conn.reader.push(chunk)) broker.handle(conn, packet);
      },
      close() {
        conn.kill();
      },
    };
  }

  handle(conn, packet) {
    this.received.push(packet);
    const { packet: codec } = this;
    switch (packet.type) {
      case 'connect':
        this.connects++;
        conn.clientId = packet.clientId;
        conn.send({ type: 'connack', sessionPresent: this.options.sessionPresent, returnCode: this.options.returnCode });
        if (this.options.returnCode !== 0) conn.kill();
        break;
      case 'subscribe': {
        const granted = packet.subscriptions.map((sub) => {
          const qos = this.options.granted ? this.options.granted(sub.topic) : sub.qos;
          if (qos !== 0x80) conn.subscriptions.set(sub.topic, qos);
          return qos;
        });
        conn.send({ type: 'suback', packetId: packet.packetId, granted });
        for (const sub of packet.subscriptions) {
          for (const [topic, message] of this.retained) {
            if (this.matches(sub.topic, topic)) conn.send({ type: 'publish', topic, payload: message, qos: 0, retain: true });
          }
        }
        break;
      }
      case 'unsubscribe':
        packet.topics.forEach((topic) => conn.subscriptions.delete(topic));
        conn.send({ type: 'unsuback', packetId: packet.packetId });
        break;
      case 'publish':
        if (packet.qos === 1 && this.options.ackPublish) conn.send({ type: 'puback', packetId: packet.packetId });
        this.publish(packet.topic, packet.payload, { retain: packet.retain });
        break;
      case 'pingreq':
        if (!this.silent) conn.send({ type: 'pingresp' });
        break;
      case 'disconnect':
        conn.kill();
        break;
      default:
        void codec;
    }
  }

  matches(filter, topic) {
    if (!this.topic) throw new Error('set broker.topic to the library topic module');
    return this.topic.matches(filter, topic);
  }

  /** Publishes from "outside" to every subscribed client (and keeps a retained message). */
  publish(topic, payload, { retain = false } = {}) {
    const data = typeof payload === 'string' ? new TextEncoder().encode(payload) : new Uint8Array(payload);
    if (retain) {
      if (data.length === 0) this.retained.delete(topic);
      else this.retained.set(topic, data);
    }
    for (const conn of this.connections) {
      for (const [filter] of conn.subscriptions) {
        if (this.matches(filter, topic)) {
          conn.send({ type: 'publish', topic, payload: data, qos: 0, retain: false });
          break;
        }
      }
    }
  }

  killAll() {
    this.connections.slice().forEach((conn) => conn.kill());
  }

  /** Packets of a type the clients sent. */
  sent(type) {
    return this.received.filter((packet) => packet.type === type);
  }
}

/**
 * A link whose tcp() leads to `broker`; `tcp(host, port, options)`,
 * `supports` and `features` like sdk/link.js. `tls: false` is an app without
 * the link-tls feature.
 */
export function fakeLink(broker, { network = ['tcp'], tls = true } = {}) {
  const features = tls ? ['link-tls'] : [];
  function tcp(host, port, options) {
    return broker.socket(host, port, options);
  }
  return {
    available: true,
    network,
    features,
    has: (channel) => network.indexOf(channel) >= 0,
    supports: (feature) => feature === 'link' || features.indexOf(String(feature).indexOf('link-') === 0 ? feature : 'link-' + feature) >= 0,
    tcp,
  };
}

/** A link with link-tls whose tcp() only records its calls and never connects (for the wss request). */
export function recordingLink({ tls = true } = {}) {
  const calls = [];
  const features = tls ? ['link-tls'] : [];
  return {
    calls,
    available: true,
    network: ['tcp'],
    features,
    has: (channel) => channel === 'tcp',
    supports: (feature) => features.indexOf(String(feature).indexOf('link-') === 0 ? feature : 'link-' + feature) >= 0,
    tcp(host, port, options) {
      calls.push({ host, port, options });
      const listeners = { close: [] };
      return {
        onConnect() {},
        onMessage() {},
        onError() {},
        onClose: (listener) => listeners.close.push(listener),
        write() {},
        close: () => listeners.close.slice().forEach((listener) => listener({})),
      };
    },
  };
}

/** A link whose tcp() is a node:net connection: for a real broker (mosquitto) on this machine. */
export function nodeLink() {
  function tcp(host, port) {
    const listeners = { connect: [], message: [], error: [], close: [] };
    const emit = (name, value) => listeners[name].slice().forEach((listener) => listener(value));
    const socket = net.connect({ host, port });
    socket.on('connect', () => emit('connect', {}));
    socket.on('data', (data) => emit('message', { message: data.buffer.slice(data.byteOffset, data.byteOffset + data.length) }));
    socket.on('error', (error) => emit('error', { errMsg: error.message, code: 'unreachable' }));
    socket.on('close', () => emit('close', {}));
    return {
      onConnect: (listener) => listeners.connect.push(listener),
      onMessage: (listener) => listeners.message.push(listener),
      onError: (listener) => listeners.error.push(listener),
      onClose: (listener) => listeners.close.push(listener),
      write: (data) => socket.write(Buffer.from(data instanceof ArrayBuffer ? new Uint8Array(data) : data)),
      close: () => socket.end(),
    };
  }
  return { available: true, network: ['tcp'], has: (channel) => channel === 'tcp', tcp };
}

/**
 * A stand-in for mqtt.Client in the discovery tests: `deliver(topic, text)`
 * hands a message to the watchers; `published` lists what was published.
 */
export class FakeClient {
  constructor(topic) {
    this.topic = topic;
    this.connected = true;
    this.watchers = [];
    this.published = [];
    this.listeners = { connect: [], close: [] };
  }

  watch(filter, listener) {
    const entry = { filter, listener };
    this.watchers.push(entry);
    return () => {
      this.watchers = this.watchers.filter((item) => item !== entry);
    };
  }

  on(name, listener) {
    (this.listeners[name] = this.listeners[name] || []).push(listener);
    return () => {
      this.listeners[name] = this.listeners[name].filter((item) => item !== listener);
    };
  }

  publish(topic, payload, options = {}) {
    this.published.push({ topic, payload: typeof payload === 'string' ? payload : String(payload), qos: options.qos || 0, retain: !!options.retain });
    return Promise.resolve();
  }

  deliver(topic, text) {
    const message = { topic, text: () => text, json: () => JSON.parse(text), retain: false, qos: 0 };
    for (const { filter, listener } of this.watchers.slice()) {
      if (this.topic.matches(filter, topic)) listener(message);
    }
  }

  setConnected(connected) {
    this.connected = connected;
    (this.listeners[connected ? 'connect' : 'close'] || []).forEach((listener) => listener({}));
  }

  /** The published messages since the last call. */
  take() {
    const out = this.published;
    this.published = [];
    return out;
  }
}
