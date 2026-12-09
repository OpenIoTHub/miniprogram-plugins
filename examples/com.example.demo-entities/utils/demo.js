// The simulated device of this repository (tools/lib/demo-device.mjs,
// npm run demo-device), written the way a protocol library is: it reaches the
// device with libs/net, keeps its entities in a libs/entities store and
// carries out their calls. A protocol family would live in
// libs/protocols/<name>/ with the same shape.

'use strict';

var DEVICE = 'demo';
var LAMP = 'light.demo_lamp';
var UPTIME = 'sensor.demo_uptime';
var LIVE = 'binary_sensor.demo_live';
var REFRESH = 'button.demo_refresh';
var RECONNECT_MS = 3000;

/**
 * Opens the device at `host:port`. `options`: `client` (net.create(link)),
 * `store` (entities.createStore()), `name` (of the device), `onError(error)`.
 * Returns `{ refresh(), close() }`.
 */
function connect(options) {
  var client = options.client;
  var store = options.store;
  var host = options.host;
  var port = options.port;
  var closed = false;
  var socket = null;
  var timer = null;

  store.setDevice({ deviceId: DEVICE, name: options.name || 'Demo switch', manufacturer: 'OpenIoTHub', model: 'Demo switch' });
  store.add({
    entityId: LAMP,
    deviceId: DEVICE,
    name: { en: 'Lamp', zh: '灯' },
    state: null,
    attributes: { supported_color_modes: ['brightness'], color_mode: 'brightness', supported_features: 0 },
  });
  store.add({
    entityId: UPTIME,
    deviceId: DEVICE,
    name: { en: 'Uptime', zh: '运行时间' },
    state: null,
    attributes: { device_class: 'duration', unit_of_measurement: 's', state_class: 'total_increasing' },
  });
  store.add({
    entityId: LIVE,
    deviceId: DEVICE,
    name: { en: 'Live updates', zh: '实时更新' },
    state: 'off',
    attributes: { device_class: 'connectivity' },
  });
  store.add({ entityId: REFRESH, deviceId: DEVICE, name: { en: 'Refresh', zh: '刷新' }, state: null });

  /** The device's status ({ on, brightness 0–100, uptime }) as entity changes. */
  function apply(status) {
    if (!status || typeof status !== 'object') return;
    store.update({
      entityId: LAMP,
      state: status.on ? 'on' : 'off',
      attributes: { brightness: Math.round((status.brightness * 255) / 100) },
      available: true,
    });
    store.update({ entityId: UPTIME, state: status.uptime, available: true });
    store.update({ entityId: REFRESH, available: true });
  }

  function api(path, body) {
    return client.json({ host: host, port: port, method: body ? 'POST' : 'GET', path: path, json: body });
  }

  function refresh() {
    return api('/api/status').then(apply);
  }

  store.handle(function (call) {
    if (call.entityId === REFRESH) {
      return refresh().then(function () {
        store.update({ entityId: REFRESH, state: new Date().toISOString() });
      });
    }
    if (call.entityId !== LAMP) throw new Error('the demo device has no ' + call.entityId);
    if (call.service === 'turn_off') return api('/api/switch', { on: false }).then(apply);
    if (call.service === 'toggle' && store.get(LAMP).state === 'on') return api('/api/switch', { on: false }).then(apply);
    var steps = api('/api/switch', { on: true });
    var level =
      call.data.brightness !== undefined ? Math.round((call.data.brightness * 100) / 255) : call.data.brightness_pct;
    if (level !== undefined) {
      steps = steps.then(function () {
        return api('/api/brightness', { value: Math.round(level) });
      });
    }
    return steps.then(apply);
  });

  // The device pushes its status on every change; reconnect when it drops.
  function listen() {
    if (closed) return;
    var current = client.webSocket({ host: host, port: port, path: '/events' });
    socket = current;
    current.onOpen(function () {
      store.update({ entityId: LIVE, state: 'on', available: true });
    });
    current.onMessage(function (event) {
      if (typeof event.data !== 'string') return;
      try {
        apply(JSON.parse(event.data));
      } catch (error) {
        // Not a status; ignore it.
      }
    });
    current.onClose(function () {
      if (socket !== current) return;
      socket = null;
      store.update({ entityId: LIVE, state: 'off' });
      if (!closed) timer = setTimeout(listen, RECONNECT_MS);
    });
  }

  refresh().catch(function (error) {
    store.setAvailable(false, DEVICE);
    store.update({ entityId: LIVE, available: true });
    if (typeof options.onError === 'function') options.onError(error);
  });
  listen();

  return {
    refresh: refresh,
    close: function () {
      closed = true;
      if (timer !== null) clearTimeout(timer);
      if (socket) socket.close({});
      socket = null;
      store.handle(null);
    },
  };
}

module.exports = { connect: connect };
