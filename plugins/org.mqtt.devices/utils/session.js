// One connection to a broker for the whole mini program: the client, the
// entity store and the discoveries, kept in getApp().globalData so the pages
// share them.

const entities = require('./libs/entities/index.js');
const mqtt = require('./libs/protocols/mqtt/index.js');
const brokers = require('./brokers.js');

function Session(link, broker) {
  this.link = link;
  this.broker = broker;
  this.fingerprint = brokers.fingerprint(broker);
  this.store = entities.createStore({ optimistic: true });
  this.listeners = [];
  this.state = 'idle';
  this.error = null;
  this.retryIn = 0;
  this.client = new mqtt.Client(link, brokers.clientOptions(broker));
  this.client.on('state', (state) => {
    this.state = state;
    this.emit();
  });
  this.client.on('reconnect', (info) => {
    this.error = info.error || null;
    this.retryIn = Math.round(info.delay / 1000);
    this.emit();
  });
  this.client.on('connect', () => {
    this.error = null;
    this.emit();
  });
  this.client.on('end', (info) => {
    this.error = info.error || null;
    this.emit();
  });
  this.discovery = mqtt.attach(this.client, this.store, {
    ha: broker.ha ? { prefix: broker.haPrefix || 'homeassistant' } : false,
    tasmota: broker.tasmota ? { prefix: broker.tasmotaPrefix || 'tasmota/discovery' } : false,
    onChange: () => this.emit(),
  });
  this.client.start();
}

/** `listener(session)` after every change of the connection or the devices; returns the function that removes it. */
Session.prototype.subscribe = function (listener) {
  this.listeners.push(listener);
  return () => {
    const index = this.listeners.indexOf(listener);
    if (index >= 0) this.listeners.splice(index, 1);
  };
};

Session.prototype.emit = function () {
  if (this.emitTimer) return;
  this.emitTimer = setTimeout(() => {
    this.emitTimer = null;
    this.listeners.slice().forEach((listener) => {
      try {
        listener(this);
      } catch (error) {
        console.error(error);
      }
    });
  }, 50);
};

Session.prototype.devices = function () {
  return this.discovery.devices();
};

Session.prototype.close = function () {
  if (this.emitTimer) clearTimeout(this.emitTimer);
  this.emitTimer = null;
  this.listeners = [];
  this.discovery.stop();
  return this.client.end().catch(() => null);
};

function app() {
  const instance = getApp();
  if (!instance.globalData) instance.globalData = {};
  return instance.globalData;
}

/** The session of `broker`, opened or reused (a changed setting opens a new one). */
function open(link, broker) {
  const data = app();
  const known = data.session;
  if (known && known.broker.id === broker.id && known.fingerprint === brokers.fingerprint(broker)) {
    if (known.state === 'closed') {
      known.close();
    } else {
      known.broker = broker;
      return known;
    }
  } else if (known) {
    known.close();
  }
  data.session = new Session(link, broker);
  return data.session;
}

function current() {
  return app().session || null;
}

function close() {
  const data = app();
  if (data.session) data.session.close();
  data.session = null;
}

/** Connects once to check a broker's settings: resolves when it accepted, rejects with its error. */
function probe(link, broker) {
  const client = new mqtt.Client(link, brokers.clientOptions(broker, { reconnect: false, connectTimeout: 8000 }));
  client.start();
  return client.opened().then(
    () => client.end(),
    (error) => {
      client.end();
      throw error;
    },
  );
}

module.exports = { open, current, close, probe, Session };
