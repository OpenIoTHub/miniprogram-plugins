// A fake ESPHome device behind a fake link: link.tcp() returns a socket of
// the wx.createTCPSocket shape whose other end speaks the native API, in
// plaintext or with Noise (NNpsk0 responder of libs/crypto). It answers
// Hello, DeviceInfo, ListEntities, SubscribeStates, Ping and Disconnect, and
// turns a SwitchCommandRequest into a new SwitchStateResponse. Every message
// it gets is kept in `received`.

/**
 * `lib` is loadEsphome(); `options`: `psk` (base64; null for plaintext),
 * `name`, `mac`, `api` ([major, minor], default [1, 12]), `info` (members of
 * DeviceInfoResponse), `entities` ([[ListEntities…Response name, fields]]),
 * `states` ([[…StateResponse name, fields]]), `hello` (false: no answer to
 * Hello).
 */
export function fakeDevice(lib, options = {}) {
  const { frames, protobuf, messages, noise, bytes } = lib;
  const settings = { name: 'kitchen', mac: '00:11:22:33:44:55', api: [1, 12], entities: [], states: [], ...options };
  const device = { received: [], connections: 0, sockets: [], pushers: [], settings };

  function encodeMessage(name, fields) {
    const definition = messages.BY_NAME[name];
    if (!definition) throw new Error(`the fake device does not know ${name}`);
    return { id: definition.id, payload: protobuf.encode(definition.fields, fields || {}, messages.TYPES) };
  }

  function decodeMessage(type, payload) {
    const definition = messages.BY_ID[type];
    return definition ? { name: definition.name, message: protobuf.decode(definition.fields, payload, messages.TYPES) } : null;
  }

  function noiseFrame(body) {
    return bytes.concat(new Uint8Array([0x01, (body.length >> 8) & 0xff, body.length & 0xff]), body);
  }

  function socket() {
    device.connections += 1;
    const listeners = { connect: [], message: [], error: [], close: [] };
    const emit = (name, value) => listeners[name].slice().forEach((listener) => listener(value));
    const plain = new frames.PlainFramer();
    let closed = false;
    let inbox = new Uint8Array(0);
    let phase = settings.psk ? 'client-hello' : 'plain';
    let handshake = null;
    let session = null;

    const end = {
      onConnect: (fn) => listeners.connect.push(fn),
      onMessage: (fn) => listeners.message.push(fn),
      onError: (fn) => listeners.error.push(fn),
      onClose: (fn) => listeners.close.push(fn),
      write(buffer) {
        if (closed) return;
        setTimeout(() => receive(new Uint8Array(buffer)), 0);
      },
      close() {
        hangUp();
      },
    };
    device.sockets.push(end);

    function hangUp() {
      if (closed) return;
      closed = true;
      setTimeout(() => emit('close', {}), 0);
    }

    function deliver(data) {
      if (closed) return;
      const copy = new Uint8Array(data);
      // A frame queued in this turn still goes out. hangUp() sets `closed`
      // before the timer runs; dropping the frame here hides Handshake MAC
      // failure and the plaintext marker, and the client only sees a close.
      setTimeout(() => {
        emit('message', { message: copy.buffer });
      }, 0);
    }

    function send(name, fields) {
      const { id, payload } = encodeMessage(name, fields);
      if (session) {
        const header = new Uint8Array([(id >> 8) & 0xff, id & 0xff, (payload.length >> 8) & 0xff, payload.length & 0xff]);
        deliver(noiseFrame(session.send.encrypt(bytes.concat(header, payload))));
      } else {
        deliver(plain.encode(id, payload));
      }
    }

    function handle(type, payload) {
      const decoded = decodeMessage(type, payload);
      if (!decoded) return;
      device.received.push(decoded);
      const { name, message } = decoded;
      if (name === 'HelloRequest') {
        if (settings.hello === false) return;
        send('HelloResponse', { apiVersionMajor: settings.api[0], apiVersionMinor: settings.api[1], serverInfo: 'fake 2026.12.0', name: settings.name });
      } else if (name === 'DeviceInfoRequest') {
        send('DeviceInfoResponse', { name: settings.name, macAddress: settings.mac, esphomeVersion: '2026.12.0', ...settings.info });
      } else if (name === 'ListEntitiesRequest') {
        settings.entities.forEach(([kind, fields]) => send(kind, fields));
        send('ListEntitiesDoneResponse', {});
      } else if (name === 'SubscribeStatesRequest') {
        settings.states.forEach(([kind, fields]) => send(kind, fields));
      } else if (name === 'SwitchCommandRequest') {
        send('SwitchStateResponse', { key: message.key, state: message.state });
      } else if (name === 'PingRequest') {
        send('PingResponse', {});
      } else if (name === 'DisconnectRequest') {
        send('DisconnectResponse', {});
        hangUp();
      }
    }

    function receive(chunk) {
      if (closed) return;
      if (phase === 'plain') {
        if (chunk[0] === 0x01 && inbox.length === 0) {
          // A plaintext device answers an encrypted hello with a plaintext frame and hangs up.
          deliver(new Uint8Array([0x00, 0x00, 0x00]));
          hangUp();
          return;
        }
        plain.push(chunk).forEach((item) => handle(item.type, item.payload));
        return;
      }
      inbox = bytes.concat(inbox, chunk);
      while (inbox.length >= 3) {
        if (inbox[0] !== 0x01) {
          // An encrypted device answers a plaintext frame with an encrypted-marker frame.
          deliver(noiseFrame(new Uint8Array([0x01])));
          hangUp();
          return;
        }
        const length = (inbox[1] << 8) | inbox[2];
        if (inbox.length < 3 + length) return;
        const body = inbox.subarray(3, 3 + length);
        inbox = inbox.subarray(3 + length);
        if (phase === 'client-hello') {
          phase = 'handshake';
        } else if (phase === 'handshake') {
          handshake = noise.handshake({
            pattern: 'NNpsk0',
            initiator: false,
            psk: noise.decodePsk(settings.psk),
            prologue: noise.ESPHOME_PROLOGUE,
          });
          const hello = bytes.concat(new Uint8Array([0x01]), bytes.fromText(`${settings.name}\0${settings.mac}\0`));
          deliver(noiseFrame(hello));
          try {
            handshake.readMessage(body.subarray(1));
          } catch (error) {
            deliver(noiseFrame(bytes.concat(new Uint8Array([0x01]), bytes.fromText('Handshake MAC failure'))));
            hangUp();
            return;
          }
          deliver(noiseFrame(bytes.concat(new Uint8Array([0x00]), handshake.writeMessage())));
          session = handshake.split();
          phase = 'transport';
        } else {
          const plainText = session.receive.decrypt(body);
          if (plainText === null) {
            hangUp();
            return;
          }
          handle((plainText[0] << 8) | plainText[1], plainText.subarray(4));
        }
      }
    }

    device.pushers.push((name, fields) => {
      if (!closed && (phase === 'plain' || phase === 'transport')) send(name, fields);
    });
    setTimeout(() => emit('connect', {}), 0);
    return end;
  }

  device.link = {
    available: true,
    network: ['tcp', 'mdns'],
    has: (channel) => channel === 'tcp' || channel === 'mdns',
    tcp: () => socket(),
    mdns: () =>
      Promise.resolve([
        {
          name: `${settings.name}._esphomelib._tcp.local.`,
          type: '_esphomelib._tcp',
          hostname: `${settings.name}.local.`,
          port: 6053,
          text: [`mac=${settings.mac.replace(/:/g, '').toLowerCase()}`, 'version=2026.12.0', ...(settings.psk ? ['api_encryption=Noise_NNpsk0_25519_ChaChaPoly_SHA256'] : [])],
          addripv4: ['192.168.1.50'],
        },
      ]),
  };

  /** Sends a message to every open connection (e.g. a state change). */
  device.push = (name, fields) => {
    device.pushers.forEach((push) => push(name, fields));
  };
  return device;
}
