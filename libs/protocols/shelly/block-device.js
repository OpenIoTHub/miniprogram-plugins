// A first-generation device kept in a libs/entities store: /settings and
// /status over HTTP, control requests (/relay/N, /roller/N, /light/N,
// /color/N, /white/N), and CoIoT through the link (coiot.js).
//
// What CoIoT says goes into the entities at once: the description (/cit/d)
// tells which value is which, and the values land in the /status members
// they stand for. Values without such a member trigger a read of /status.
// CoIoT is heard on the multicast group where the link can listen to it;
// otherwise a GET /cit/s goes to the device's address every few seconds.
// While neither brings anything, /status is polled every few seconds.

'use strict';

var common = require('./common.js');
var coiot = require('./coiot.js');
var blockEntities = require('./block-entities.js');

var COIOT_ASK = 3000;
/** CoIoT counts as working while an answer came within this time. */
var COIOT_ALIVE = 12000;
/** A device announces itself about every 15 seconds; three missed and multicast counts as silent. */
var MULTICAST_ALIVE = 50000;
var POLL_COIOT = 30000;
var POLL_MULTICAST = 60000;
var POLL_HTTP = 5000;
var REFRESH_DELAY = 200;
var TIMEOUT = 10000;

/**
 * `options`: `client` (net.create(link)), `store`, `host`, `port` (where HTTP
 * goes), `coapHost` (the device's IPv4 address in the gateway's network, for
 * CoIoT; null when unknown), `coiot` (a coiot.Channel or null), `info` (the
 * answer of GET /shelly), `auth` (`{ username, password }` or null), `name`,
 * `onState(state)` with `{ phase, transport, error }` as rpc-device.js, the
 * transport being `multicast` (the group is heard), `coiot` (asked) or
 * `http` (polled).
 */
function BlockDevice(options) {
  this.options = options;
  this.client = options.client;
  this.store = options.store;
  this.host = options.host;
  this.port = options.port || 80;
  this.info = options.info || {};
  this.auth = options.auth || null;
  this.coiot = options.coiot || null;
  this.coapHost = options.coapHost || null;
  this.key = common.macKey(this.info.mac);
  this.deviceId = 'shelly_' + this.key;
  this.binding = new common.Binding(this.store, this.deviceId);
  this.settings = null;
  this.status = null;
  this.closed = false;
  this.timers = { poll: null, ask: null, refresh: null };
  this.lastCoiot = 0;
  this.lastMulticast = 0;
  this.lastValues = null;
  this.sensors = null;
  this.describing = false;
  this.unsubscribe = null;
  this.state = { phase: 'connecting', transport: 'http', error: null };
}

BlockDevice.prototype.report = function (change) {
  var next = { phase: this.state.phase, transport: this.state.transport, error: this.state.error };
  var keys = Object.keys(change);
  for (var i = 0; i < keys.length; i++) next[keys[i]] = change[keys[i]];
  if (next.phase === this.state.phase && next.transport === this.state.transport && next.error === this.state.error) return;
  this.state = next;
  if (typeof this.options.onState === 'function') this.options.onState(next);
};

/** GET `path` with `query`, as JSON; Basic authentication when a password is set. */
BlockDevice.prototype.http = function (path, query) {
  return this.client
    .json({
      host: this.host,
      port: this.port,
      path: path,
      query: query,
      timeout: TIMEOUT,
      auth: this.auth ? { username: this.auth.username || 'admin', password: this.auth.password || '', basic: true } : undefined,
    })
    .catch(function (error) {
      if (error && error.code === 'http_401') throw common.ShellyError('unauthorized', 'the user name or password is missing or wrong');
      throw error;
    });
};

/** A control request; its answer is the new status of that channel. */
BlockDevice.prototype.command = function (path, query, section) {
  var self = this;
  return this.http(path, query).then(function (answer) {
    if (common.isObject(answer) && section && self.status && Array.isArray(self.status[section[0]])) {
      var list = self.status[section[0]];
      list[section[1]] = common.merge(common.merge({}, list[section[1]] || {}), answer);
      self.binding.apply(self.status);
    }
    self.refreshSoon();
    return answer;
  });
};

BlockDevice.prototype.start = function () {
  var self = this;
  this.store.setDevice({ deviceId: this.deviceId, name: this.options.name || 'Shelly', manufacturer: 'Shelly', model: this.info.type || '' });
  if (this.coiot && (this.coapHost || this.key)) {
    this.unsubscribe = this.coiot.subscribe(this.coapHost, this.info.mac, function (message) {
      self.coiotMessage(message);
    });
    if (this.coapHost) this.ask();
  }
  return this.load();
};

BlockDevice.prototype.load = function () {
  var self = this;
  this.report({ phase: 'connecting', error: null });
  return this.http('/settings')
    .then(function (settings) {
      self.settings = settings || {};
      return self.http('/status');
    })
    .then(function (status) {
      self.status = status || {};
      self.describeDevice();
      self.rebuild();
      self.binding.apply(self.status);
      self.report({ phase: 'online', error: null });
      self.schedulePoll();
      self.loadDescription();
    })
    .catch(function (error) {
      self.failed(error);
    });
};

/** Whether the device sleeps between reports (battery devices): HTTP reaches it only while it is awake. */
BlockDevice.prototype.sleeps = function () {
  return this.info.sleep_mode === true || !!(this.settings && common.isObject(this.settings.sleep_mode));
};

/** Reads /cit/d over HTTP, or asks for it over CoAP, so that CoIoT values can be told apart. */
BlockDevice.prototype.loadDescription = function () {
  var self = this;
  if (this.sensors || this.describing || !this.coiot) return;
  this.describing = true;
  this.http('/cit/d').then(
    function (payload) {
      self.describing = false;
      self.sensors = coiot.describe(payload) || self.sensors;
    },
    function () {
      self.describing = false;
      if (!self.sensors && self.coapHost) {
        try {
          self.coiot.request(self.coapHost, 'd');
        } catch (error) {
          // Without a description CoIoT only triggers reads of /status.
        }
      }
    }
  );
};

BlockDevice.prototype.describeDevice = function () {
  var device = (this.settings && this.settings.device) || {};
  this.store.setDevice({
    deviceId: this.deviceId,
    name: (this.settings && this.settings.name) || device.hostname || this.options.name || 'Shelly',
    manufacturer: 'Shelly',
    model: this.info.type || device.type || '',
    swVersion: this.info.fw || (this.settings && this.settings.fw) || '',
  });
};

BlockDevice.prototype.rebuild = function () {
  var self = this;
  this.binding.set(
    blockEntities.describe({
      key: this.key,
      model: this.info.type,
      settings: this.settings,
      status: this.status,
      command: function (path, query, section) {
        return self.command(path, query, section);
      },
    })
  );
};

BlockDevice.prototype.failed = function (error) {
  if (this.closed) return;
  if (error && error.code === 'unauthorized') {
    this.report({ phase: 'auth', error: error });
    return;
  }
  // A sleeping device heard on the group keeps its last values until it reports again.
  var asleep = this.sleeps() && this.listening() && this.status;
  if (!asleep) this.binding.setAvailable(false);
  this.report({ phase: 'offline', error: error || null });
  this.schedulePoll(POLL_HTTP);
};

/** Reads /status now (/settings too when the first read failed). */
BlockDevice.prototype.refresh = function () {
  var self = this;
  if (!this.settings || !this.status) return this.load();
  return this.http('/status').then(
    function (status) {
      self.status = status || {};
      self.rebuild();
      self.binding.apply(self.status);
      self.report({ phase: 'online', error: null });
    },
    function (error) {
      self.failed(error);
    }
  );
};

BlockDevice.prototype.refreshSoon = function () {
  var self = this;
  if (this.closed || this.timers.refresh) return;
  this.timers.refresh = setTimeout(function () {
    self.timers.refresh = null;
    self.refresh();
  }, REFRESH_DELAY);
};

BlockDevice.prototype.coiotAlive = function () {
  return this.multicastAlive() || (this.lastCoiot > 0 && Date.now() - this.lastCoiot < COIOT_ALIVE);
};

BlockDevice.prototype.multicastAlive = function () {
  return this.lastMulticast > 0 && Date.now() - this.lastMulticast < MULTICAST_ALIVE && this.listening();
};

/** Whether the shared channel hears the multicast group. */
BlockDevice.prototype.listening = function () {
  return !!(this.coiot && typeof this.coiot.listening === 'function' && this.coiot.listening());
};

BlockDevice.prototype.transport = function () {
  if (this.multicastAlive()) return 'multicast';
  if (this.coiotAlive()) return 'coiot';
  return 'http';
};

BlockDevice.prototype.schedulePoll = function (delay) {
  var self = this;
  if (this.closed || this.state.phase === 'auth') return;
  clearTimeout(this.timers.poll);
  this.timers.poll = null;
  // A sleeping device does not answer between reports; on the group its reports come by themselves.
  if (this.sleeps() && this.listening() && this.status) return;
  var wait = delay !== undefined ? delay : this.multicastAlive() ? POLL_MULTICAST : this.coiotAlive() ? POLL_COIOT : POLL_HTTP;
  this.timers.poll = setTimeout(function () {
    self.timers.poll = null;
    Promise.resolve(self.refresh()).then(function () {
      if (!self.timers.poll) self.schedulePoll();
    });
  }, wait);
};

/** Sends GET /cit/s (unless the group already brings the status) and plans the next one. */
BlockDevice.prototype.ask = function () {
  var self = this;
  if (this.closed || !this.coiot) return;
  if (!this.multicastAlive()) {
    try {
      this.coiot.request(this.coapHost, 's');
    } catch (error) {
      // The channel is gone; HTTP polling goes on.
    }
  }
  if (this.lastCoiot > 0 && this.state.phase === 'online') this.report({ transport: this.transport() });
  this.timers.ask = setTimeout(function () {
    self.timers.ask = null;
    self.ask();
  }, COIOT_ASK);
};

/**
 * A CoIoT message of this device. A description is kept; a status (`G`)
 * goes into the entities as far as the description tells, and values that
 * changed without a counterpart in /status trigger a read of it.
 */
BlockDevice.prototype.coiotMessage = function (message) {
  var description = coiot.describe(message.payload);
  if (description) {
    this.sensors = description;
    return;
  }
  var values = coiot.statusValues(message.payload);
  if (!values) return;
  var wasAlive = this.coiotAlive();
  var wasMulticast = this.multicastAlive();
  this.lastCoiot = Date.now();
  if (message.via === 'multicast') this.lastMulticast = this.lastCoiot;
  var previous = this.lastValues;
  this.lastValues = values;
  if (this.state.phase === 'auth') return;
  if (this.state.phase === 'offline' || !this.status) {
    // Back, or a sleeping device woke up: read it while it listens.
    this.refreshSoon();
    return;
  }
  this.report({ transport: this.transport() });
  if (this.sensors && coiot.applyStatus(this.status, coiot.toStatus(this.sensors, values))) {
    this.binding.apply(this.status);
  }
  if (previous && !this.sleeps()) {
    var ids = Object.keys(values);
    for (var i = 0; i < ids.length; i++) {
      if (previous[ids[i]] === values[ids[i]]) continue;
      var one = {};
      one[ids[i]] = values[ids[i]];
      if (!this.sensors || Object.keys(coiot.toStatus(this.sensors, one)).length === 0) {
        this.refreshSoon();
        break;
      }
    }
  }
  if (!this.sensors) this.loadDescription();
  if (!wasAlive || wasMulticast !== this.multicastAlive()) this.schedulePoll();
};

BlockDevice.prototype.handle = function (call) {
  if (!this.binding.has(call.entityId)) return undefined;
  return this.binding.call(call);
};

/** Uses other credentials (null for none) and reads the device again. */
BlockDevice.prototype.setAuth = function (auth) {
  this.auth = auth || null;
  return this.load();
};

BlockDevice.prototype.close = function () {
  this.closed = true;
  clearTimeout(this.timers.poll);
  clearTimeout(this.timers.ask);
  clearTimeout(this.timers.refresh);
  if (this.unsubscribe) this.unsubscribe();
  this.unsubscribe = null;
};

module.exports = { BlockDevice: BlockDevice };
