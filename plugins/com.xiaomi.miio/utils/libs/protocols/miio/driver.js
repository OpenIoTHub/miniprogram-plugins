// A miIO device in a libs/entities store: reads its properties after the
// spec of its model (models.js), keeps the entities up to date by polling,
// and carries out their calls as miIO commands or MIoT property writes.

'use strict';

var models = require('./models.js');
var MiioError = require('./errors.js').MiioError;

var DEFAULT_INTERVAL = 15000;
var SETTLE_MS = 700;

function assign(target, source) {
  if (source) {
    var keys = Object.keys(source);
    for (var i = 0; i < keys.length; i++) target[keys[i]] = source[keys[i]];
  }
  return target;
}

function slug(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'device';
}

/**
 * `options`:
 *   device     a Device (device.js) with its token
 *   store      entities.createStore()
 *   model      the model (miIO.info) — picks the spec
 *   info       the answer of miIO.info, when there is one
 *   deviceId   the device's id in the store (default `miio_<device id>`)
 *   name, room shown on the device card
 *   interval   ms between reads (15000); 0 reads only on refresh()
 *   handle     false to leave store.handle() to the caller, who passes calls to handle(call)
 *   onError(error), onUpdate(values)
 * Returns `{ spec, context, refresh(), handle(call), values(), close() }`.
 */
function attach(options) {
  var settings = options || {};
  var device = settings.device;
  var store = settings.store;
  if (!device || !store) throw MiioError('bad_request', 'attach needs a device and a store');
  var model = settings.model || device.model || '';
  var spec = models.specOf(model);
  var context = { model: model, info: settings.info || {}, device: device };
  if (typeof spec.setup === 'function') spec.setup(context);
  var storeId = settings.deviceId || 'miio_' + (device.deviceId === null ? slug(device.host) : device.deviceId);
  var prefix = slug(storeId);
  var interval = settings.interval === 0 ? 0 : settings.interval > 0 ? settings.interval : DEFAULT_INTERVAL;
  var values = {};
  var descriptors = {};
  var created = false;
  var closed = false;
  var timer = null;
  var reading = null;

  store.setDevice({
    deviceId: storeId,
    name: settings.name || model || 'miIO',
    manufacturer: 'Xiaomi',
    model: model || undefined,
    swVersion: context.info.fw_ver || undefined,
    room: settings.room || undefined,
  });

  function entityIdOf(descriptor) {
    return descriptor.domain + '.' + prefix + '_' + descriptor.key;
  }

  function read() {
    if (typeof spec.read === 'function') return spec.read(device, context);
    var props = spec.props || {};
    var keys = Object.keys(props);
    var names = [];
    var miot = [];
    keys.forEach(function (key) {
      var prop = props[key];
      if (prop.siid !== undefined) miot.push({ siid: prop.siid, piid: prop.piid, key: key });
      else if (prop.get) names.push(prop.get);
    });
    var plain = names.length > 0 ? device.getProp(names, spec.batch) : Promise.resolve({});
    return plain.then(function (miioValues) {
      var miotRead = miot.length > 0 ? device.getProperties(miot) : Promise.resolve({});
      return miotRead.then(function (miotValues) {
        var out = {};
        keys.forEach(function (key) {
          var prop = props[key];
          var value = prop.siid !== undefined ? miotValues[key] : miioValues[prop.get];
          out[key] = value === undefined ? null : value;
        });
        return out;
      });
    });
  }

  function stateOf(descriptor, v) {
    return typeof descriptor.state === 'function' ? descriptor.state(v, context) : null;
  }

  function attributesOf(descriptor, v) {
    return assign(assign({}, descriptor.attributes), typeof descriptor.attrs === 'function' ? descriptor.attrs(v, context) : null);
  }

  function apply(v) {
    values = v || {};
    if (!created) {
      created = true;
      spec.entities.forEach(function (descriptor) {
        if (descriptor.optional) {
          var source = descriptor.source !== undefined ? values[descriptor.source] : stateOf(descriptor, values);
          if (source === null || source === undefined) return;
        }
        var entityId = entityIdOf(descriptor);
        descriptors[entityId] = descriptor;
        store.add({
          entityId: entityId,
          domain: descriptor.domain,
          deviceId: storeId,
          name: descriptor.name,
          state: stateOf(descriptor, values),
          attributes: attributesOf(descriptor, values),
        });
      });
    } else {
      Object.keys(descriptors).forEach(function (entityId) {
        var descriptor = descriptors[entityId];
        store.update({
          entityId: entityId,
          state: stateOf(descriptor, values),
          attributes: typeof descriptor.attrs === 'function' ? descriptor.attrs(values, context) : undefined,
          available: true,
        });
      });
    }
    if (typeof settings.onUpdate === 'function') settings.onUpdate(values);
  }

  function schedule(delay) {
    if (closed) return;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (delay === null) return;
    timer = setTimeout(function () {
      timer = null;
      refresh().catch(function () {});
    }, delay);
  }

  /** Reads the device now; resolves with the values, rejects (and marks the entities unavailable) on failure. */
  function refresh() {
    if (closed) return Promise.reject(MiioError('closed', 'the driver was closed'));
    if (reading) return reading;
    reading = read().then(
      function (v) {
        reading = null;
        if (closed) return v;
        apply(v);
        schedule(interval > 0 ? interval : null);
        return v;
      },
      function (error) {
        reading = null;
        if (closed) throw error;
        store.setAvailable(false, storeId);
        if (typeof settings.onError === 'function') settings.onError(error);
        schedule(interval > 0 ? interval : null);
        throw error;
      }
    );
    return reading;
  }

  function exec(op) {
    if (op.wait > 0) {
      return new Promise(function (resolve) {
        setTimeout(resolve, op.wait);
      });
    }
    if (op.send) return device.send(op.send, op.params);
    if (op.action) return device.action(op.action[0], op.action[1], op.in);
    if (op.set !== undefined) {
      var prop = (spec.props || {})[op.set];
      if (!prop) return Promise.reject(MiioError('unsupported', 'the spec of ' + model + ' has no property ' + op.set));
      var value = op.value;
      if (prop.siid !== undefined) {
        return device.setProperties([{ siid: prop.siid, piid: prop.piid, value: prop.encode ? prop.encode(value, context) : value, key: op.set }]);
      }
      if (typeof prop.set === 'function') {
        var command = prop.set(value, context);
        return device.send(command.method, command.params);
      }
      if (typeof prop.set === 'string') return device.send(prop.set, prop.encode ? prop.encode(value, context) : [value]);
      return Promise.reject(MiioError('unsupported', op.set + ' cannot be changed'));
    }
    return Promise.reject(MiioError('bad_request', 'an op is set, send, action or wait'));
  }

  /** Carries out a call of the store for one of this device's entities; undefined for another entity. */
  function handle(call) {
    var descriptor = descriptors[call.entityId];
    if (!descriptor) return undefined;
    var services = descriptor.services || {};
    var run = services[call.service];
    if (!run && call.service === 'toggle') run = services[call.entity && call.entity.state === 'on' ? 'turn_off' : 'turn_on'];
    if (!run) return Promise.reject(MiioError('unsupported', call.entityId + ' has no service ' + call.service));
    var ops;
    try {
      ops = run(call.data || {}, values, context) || [];
    } catch (error) {
      return Promise.reject(error);
    }
    return ops
      .reduce(function (previous, op) {
        return previous.then(function () {
          return exec(op);
        });
      }, Promise.resolve())
      .then(function (result) {
        schedule(SETTLE_MS);
        return result;
      });
  }

  if (settings.handle !== false) {
    store.handle(function (call) {
      var result = handle(call);
      if (result === undefined) throw MiioError('not_found', 'no entity ' + call.entityId + ' on this device');
      return result;
    });
  }

  return {
    spec: spec,
    context: context,
    deviceId: storeId,
    refresh: refresh,
    handle: handle,
    values: function () {
      return assign({}, values);
    },
    close: function () {
      closed = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      if (settings.handle !== false) store.handle(null);
    },
  };
}

module.exports = { attach: attach };
