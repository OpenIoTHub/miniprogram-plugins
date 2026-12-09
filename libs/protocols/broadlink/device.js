// One Broadlink device over a shared UDP channel: authentication, frames
// resent every second until the answer with the same counter arrives, and the
// commands of the remotes (RM), plugs (SP) and the A1 sensor.

'use strict';

var bytes = require('../../bytes/bytes.js');
var datagram = require('./datagram.js');
var packet = require('./packet.js');
var types = require('./types.js');

var BroadlinkError = packet.BroadlinkError;

function delay(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

function uint32(value) {
  return new Uint8Array([value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff]);
}

function readUint32(data, offset) {
  return (data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16)) + data[offset + 3] * 0x1000000;
}

function signed8(value) {
  return value & 0x80 ? value - 0x100 : value;
}

/**
 * `options`: `udp` (link.datagram() or datagram.wrap()), `host`, `port` (80),
 * `devtype` and `mac` from the hello answer, `timeout` (ms per request,
 * 10000), `interval` (ms between resends, 1000).
 */
function BroadlinkDevice(options) {
  if (!options || typeof options.host !== 'string') throw BroadlinkError('bad_request', 'a Broadlink device needs host');
  this.udp = datagram.wrap(options.udp);
  this.host = options.host;
  this.port = options.port || packet.PORT;
  this.devtype = options.devtype;
  this.mac = packet.macText(options.mac);
  this.type = types.lookup(options.devtype);
  if (!this.type) throw BroadlinkError('unsupported', 'device type 0x' + Number(options.devtype).toString(16) + ' is not supported');
  this.session = new packet.Session(options.devtype, options.mac);
  this.timeout = options.timeout || 10000;
  this.interval = options.interval || 1000;
  this.authenticated = false;
  this._queue = Promise.resolve();
  this._recent = [];
  this._closed = false;
}

BroadlinkDevice.prototype._serial = function (run) {
  var self = this;
  var next = this._queue.then(function () {
    if (self._closed) throw BroadlinkError('closed', 'the device was closed');
    return run();
  });
  this._queue = next.catch(function () {});
  return next;
};

/** Sends one frame and resolves with the answer `{ error, encrypted }`. */
BroadlinkDevice.prototype._exchange = function (packetType, payload) {
  var self = this;
  var framed = this.session.frame(packetType, payload);
  this._recent.push(framed.count);
  if (this._recent.length > 16) this._recent.shift();
  return new Promise(function (resolve, reject) {
    var done = false;
    var timer = null;
    function finish(error, value) {
      if (done) return;
      done = true;
      unsubscribe();
      clearTimeout(timer);
      clearTimeout(deadline);
      if (error) reject(error);
      else resolve(value);
    }
    var unsubscribe = self.udp.subscribe(function (message) {
      if (message.host !== self.host) return;
      var answer = packet.parseFrame(message.data);
      if (!answer) return;
      // A late answer to an earlier request carries that request's counter.
      if (answer.count !== framed.count && self._recent.indexOf(answer.count) >= 0) return;
      finish(null, answer);
    });
    function send() {
      if (done) return;
      try {
        self.udp.send(self.host, self.port, framed.packet);
      } catch (error) {
        finish(error);
        return;
      }
      timer = setTimeout(send, self.interval);
    }
    var deadline = setTimeout(function () {
      finish(BroadlinkError('timeout', 'the device did not answer'));
    }, self.timeout);
    send();
  });
};

BroadlinkDevice.prototype._auth = function () {
  var self = this;
  this.session.reset();
  this.authenticated = false;
  return this._exchange(0x65, packet.authPayload()).then(function (answer) {
    if (answer.error) throw packet.deviceError(answer.error);
    var payload = self.session.decrypt(answer.encrypted);
    if (payload.length < 0x14) throw BroadlinkError('protocol', 'the authentication answer is too short');
    self.session.id = readUint32(payload, 0);
    self.session.key = new Uint8Array(payload.subarray(0x04, 0x14));
    self.authenticated = true;
    return true;
  });
};

/** Authenticates (gets a session key and id). A locked device refuses. */
BroadlinkDevice.prototype.auth = function () {
  var self = this;
  return this._serial(function () {
    return self._auth();
  });
};

/**
 * Sends a command frame (authenticating first when needed, and once more
 * when the device says the session ended); resolves with the decrypted
 * payload of the answer.
 */
BroadlinkDevice.prototype.request = function (packetType, payload) {
  var self = this;
  return this._serial(function () {
    var ready = self.authenticated ? Promise.resolve() : self._auth();
    return ready
      .then(function () {
        return self._exchange(packetType, payload);
      })
      .then(function (answer) {
        if (packet.REAUTH.indexOf(answer.error) < 0) return answer;
        return self._auth().then(function () {
          return self._exchange(packetType, payload);
        });
      })
      .then(function (answer) {
        if (answer.error) throw packet.deviceError(answer.error);
        return self.session.decrypt(answer.encrypted);
      });
  });
};

// Remotes (RM): the command is a 32-bit code before the data; newer models
// put the length in front and in their answer.
BroadlinkDevice.prototype.rmCommand = function (command, data) {
  var body = data ? bytes.of(data) : new Uint8Array(0);
  var long = this.type.framing === 'long';
  var head = long
    ? bytes.concat(new Uint8Array([(body.length + 4) & 0xff, ((body.length + 4) >> 8) & 0xff]), uint32(command))
    : uint32(command);
  return this.request(0x6a, bytes.concat(head, body)).then(function (payload) {
    if (!long) return payload.subarray(4);
    var length = payload[0] | (payload[1] << 8);
    return payload.subarray(6, Math.min(payload.length, length + 2));
  });
};

/** Sends an IR or RF code (bytes, or base64 as Home Assistant stores them). */
BroadlinkDevice.prototype.sendData = function (code) {
  var data = typeof code === 'string' ? bytes.fromBase64(code) : bytes.of(code);
  if (!data || data.length === 0) throw BroadlinkError('bad_request', 'the code is empty');
  return this.rmCommand(0x2, data).then(function () {});
};

BroadlinkDevice.prototype.enterLearning = function () {
  return this.rmCommand(0x3).then(function () {});
};

/** The learned code, or null while there is none yet. */
BroadlinkDevice.prototype.checkData = function () {
  return this.rmCommand(0x4).then(
    function (data) {
      return data.length ? new Uint8Array(data) : null;
    },
    function (error) {
      if (error.deviceCode === -5 || error.deviceCode === -10) return null;
      throw error;
    }
  );
};

BroadlinkDevice.prototype.sweepFrequency = function () {
  return this.rmCommand(0x19).then(function () {});
};

/** `{ found, frequency }` (MHz) while sweeping for an RF remote. */
BroadlinkDevice.prototype.checkFrequency = function () {
  return this.rmCommand(0x1a).then(function (data) {
    return { found: data[0] === 1, frequency: data.length >= 5 ? readUint32(data, 1) / 1000 : null };
  });
};

BroadlinkDevice.prototype.findRfPacket = function (frequency) {
  return this.rmCommand(0x1b, frequency ? uint32(Math.round(frequency * 1000)) : null).then(function () {});
};

BroadlinkDevice.prototype.cancelLearning = function () {
  return this.rmCommand(0x1e).then(function () {});
};

/** `{ temperature?, humidity? }` of an RM with sensors; `{}` for the others. */
BroadlinkDevice.prototype.rmSensors = function () {
  var type = this.type;
  if (type.temperature === 100) {
    return this.rmCommand(0x24).then(function (data) {
      return { temperature: signed8(data[0]) + signed8(data[1]) / 100, humidity: data[2] + data[3] / 100 };
    });
  }
  if (type.temperature === 10) {
    return this.rmCommand(0x1).then(function (data) {
      return { temperature: signed8(data[0]) + signed8(data[1]) / 10 };
    });
  }
  return this.rmCommand(0x1).then(function () {
    return {};
  });
};

/**
 * Learns one code. `options.kind`: `ir` (default) or `rf`; `timeout` (ms,
 * 30000); `onStep(step)` with `press`, `sweep` (hold the button), `found`
 * (`frequency`), `press_again`. Resolves with the code as bytes.
 */
BroadlinkDevice.prototype.learn = function (options) {
  var self = this;
  var settings = options || {};
  var timeout = settings.timeout || 30000;
  var step = typeof settings.onStep === 'function' ? settings.onStep : function () {};
  var started = Date.now();
  var cancelled = false;
  function poll(check) {
    if (cancelled) return Promise.reject(BroadlinkError('cancelled', 'learning was cancelled'));
    if (Date.now() - started > timeout) {
      return self
        .cancelLearning()
        .catch(function () {})
        .then(function () {
          throw BroadlinkError('timeout', 'no code arrived in time');
        });
    }
    return delay(500)
      .then(check)
      .then(function (value) {
        return value ? value : poll(check);
      });
  }
  var run;
  if (settings.kind === 'rf') {
    if (!this.type.rf) return Promise.reject(BroadlinkError('unsupported', 'this remote cannot learn RF codes'));
    var frequency = null;
    run = this.sweepFrequency()
      .then(function () {
        step({ step: 'sweep' });
        return poll(function () {
          return self.checkFrequency().then(function (result) {
            if (!result.found) return null;
            frequency = result.frequency;
            return true;
          });
        });
      })
      .then(function () {
        step({ step: 'found', frequency: frequency });
        return self.findRfPacket(frequency);
      })
      .then(function () {
        step({ step: 'press_again' });
        return poll(function () {
          return self.checkData();
        });
      });
  } else {
    run = this.enterLearning().then(function () {
      step({ step: 'press' });
      return poll(function () {
        return self.checkData();
      });
    });
  }
  run.cancel = function () {
    cancelled = true;
    return self.cancelLearning().catch(function () {});
  };
  return run;
};

// Plugs (SP).

function spPacket(first, value) {
  var payload = new Uint8Array(16);
  payload[0] = first;
  if (value !== undefined) payload[4] = value;
  return payload;
}

function jsonPacket(family, flag, state) {
  var data = bytes.fromText(JSON.stringify(state));
  var long = family === 'sp4b';
  var head = new Uint8Array(long ? 14 : 12);
  var o = long ? 2 : 0;
  if (long) {
    head[0] = (12 + data.length) & 0xff;
    head[1] = ((12 + data.length) >> 8) & 0xff;
  }
  head[o] = 0xa5;
  head[o + 1] = 0xa5;
  head[o + 2] = 0x5a;
  head[o + 3] = 0x5a;
  head[o + 6] = flag;
  head[o + 7] = 0x0b;
  head.set(uint32(data.length), o + 8);
  var whole = bytes.concat(head, data);
  var sum = packet.checksum(whole, long ? 2 : 0);
  whole[o + 4] = sum & 0xff;
  whole[o + 5] = (sum >> 8) & 0xff;
  return whole;
}

function jsonState(family, payload) {
  var offset = family === 'sp4b' ? 0x0a : 0x08;
  var length = readUint32(payload, offset);
  var text = bytes.decodeText(payload.subarray(offset + 4, offset + 4 + length));
  try {
    return JSON.parse(text);
  } catch (error) {
    throw BroadlinkError('protocol', 'the plug answered no JSON');
  }
}

/**
 * The state of a plug: `{ pwr, ntlight?, power?, current?, volt?,
 * totalconsum?, overload? }` (power in W, energy in kWh as the library gives it).
 */
BroadlinkDevice.prototype.getState = function () {
  var self = this;
  var type = this.type;
  if (type.kind !== 'switch' || !type.read) return Promise.reject(BroadlinkError('unsupported', 'the device reports no state'));
  if (type.json) {
    return this.request(0x6a, jsonPacket(type.json, 1, {})).then(function (payload) {
      var state = jsonState(type.json, payload);
      if (type.sensors) {
        ['current', 'volt', 'power', 'totalconsum', 'overload'].forEach(function (name) {
          if (state[name] === undefined || state[name] === -1) delete state[name];
          else state[name] = state[name] / 1000;
        });
      }
      return state;
    });
  }
  return this.request(0x6a, spPacket(1)).then(function (payload) {
    var state = { pwr: payload[4] & 1 ? 1 : 0 };
    if (type.nightlight) state.ntlight = payload[4] & 2 ? 1 : 0;
    if (!type.energy) return state;
    return self.getEnergy().then(function (energy) {
      state.power = energy;
      return state;
    });
  });
};

BroadlinkDevice.prototype.getEnergy = function () {
  if (this.type.energy === 'sp2s') {
    return this.request(0x6a, spPacket(4)).then(function (payload) {
      return (payload[4] | (payload[5] << 8) | (payload[6] << 16)) / 1000;
    });
  }
  if (this.type.energy === 'sp3s') {
    return this.request(0x6a, new Uint8Array([8, 0, 254, 1, 5, 1, 0, 0, 0, 45])).then(function (payload) {
      var digits = bytes.toHex(new Uint8Array([payload[7], payload[6], payload[5]]));
      return parseInt(digits, 10) / 100;
    });
  }
  return Promise.reject(BroadlinkError('unsupported', 'the plug does not measure energy'));
};

/** Sets `{ pwr?, ntlight? }`; resolves with the new state when the plug reports it. */
BroadlinkDevice.prototype.setState = function (change) {
  var self = this;
  var type = this.type;
  if (type.kind !== 'switch') return Promise.reject(BroadlinkError('unsupported', 'the device is not a plug'));
  if (type.json) {
    var state = {};
    if (change.pwr !== undefined) state.pwr = change.pwr ? 1 : 0;
    if (change.ntlight !== undefined) state.ntlight = change.ntlight ? 1 : 0;
    return this.request(0x6a, jsonPacket(type.json, 2, state)).then(function (payload) {
      return jsonState(type.json, payload);
    });
  }
  if (type.family === 'sp1') {
    return this.request(0x66, new Uint8Array([change.pwr ? 1 : 0, 0, 0, 0])).then(function () {
      return { pwr: change.pwr ? 1 : 0 };
    });
  }
  var current = type.nightlight && (change.pwr === undefined || change.ntlight === undefined) ? this.getState() : Promise.resolve({});
  return current.then(function (now) {
    var pwr = change.pwr !== undefined ? change.pwr : now.pwr;
    var light = change.ntlight !== undefined ? change.ntlight : now.ntlight;
    var value = (pwr ? 1 : 0) | (type.nightlight && light ? 2 : 0);
    return self.request(0x6a, spPacket(2, value)).then(function () {
      var result = { pwr: pwr ? 1 : 0 };
      if (type.nightlight) result.ntlight = light ? 1 : 0;
      return result;
    });
  });
};

// The A1 environment sensor.

var A1_LIGHT = ['dark', 'dim', 'normal', 'bright'];
var A1_AIR = ['excellent', 'good', 'normal', 'bad'];
var A1_NOISE = ['quiet', 'normal', 'noisy'];

/** `{ temperature, humidity, light, air_quality, noise }` of an A1. */
BroadlinkDevice.prototype.a1Sensors = function () {
  return this.request(0x6a, new Uint8Array([1])).then(function (data) {
    return {
      temperature: data[4] + data[5] / 10,
      humidity: data[6] + data[7] / 10,
      light: A1_LIGHT[data[8]] || 'unknown',
      air_quality: A1_AIR[data[10]] || 'unknown',
      noise: A1_NOISE[data[12]] || 'unknown'
    };
  });
};

BroadlinkDevice.prototype.close = function () {
  this._closed = true;
};

/**
 * Broadcasts the hello (or sends it to one address) and collects the answers.
 * `options`: `address` (255.255.255.255), `timeout` (ms, 5000), `interval` (ms
 * between sends, 1000), `onDevice(info)`. Resolves with `{ devtype, mac,
 * name, locked, host, port, type }`, one per MAC (`type` is null for a
 * device this library does not drive).
 */
function scan(channel, options) {
  var udp = datagram.wrap(channel);
  var settings = options || {};
  var address = settings.address || '255.255.255.255';
  var found = {};
  var list = [];
  var unsubscribe = udp.subscribe(function (message) {
    var info = packet.parseHello(message.data, message.host, message.port);
    if (!info || found[info.mac]) return;
    info.type = types.lookup(info.devtype);
    found[info.mac] = info;
    list.push(info);
    if (typeof settings.onDevice === 'function') settings.onDevice(info);
  });
  var timeout = settings.timeout || 5000;
  var interval = settings.interval || 1000;
  var started = Date.now();
  function round() {
    if (Date.now() - started >= timeout) return Promise.resolve();
    try {
      udp.send(address, packet.PORT, packet.hello());
    } catch (error) {
      return Promise.reject(error);
    }
    return delay(Math.min(interval, timeout - (Date.now() - started))).then(round);
  }
  return round().then(
    function () {
      unsubscribe();
      return list;
    },
    function (error) {
      unsubscribe();
      throw error;
    }
  );
}

module.exports = { BroadlinkDevice: BroadlinkDevice, scan: scan, A1_LIGHT: A1_LIGHT, A1_AIR: A1_AIR, A1_NOISE: A1_NOISE };
