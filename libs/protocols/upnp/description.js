// UPnP Device Architecture 2.0, 2.3 (device description) and 2.5 (service
// description, SCPD): the documents a device serves at its LOCATION and at
// every SCPDURL, read into plain objects.

'use strict';

var xml = require('./xml.js');
var url = require('./url.js');

var DEVICE_FIELDS = [
  'deviceType',
  'friendlyName',
  'manufacturer',
  'manufacturerURL',
  'modelDescription',
  'modelName',
  'modelNumber',
  'modelURL',
  'serialNumber',
  'UDN',
  'UPC',
  'presentationURL',
];

function DescriptionError(message) {
  var error = new Error(message);
  error.name = 'OihError';
  error.code = 'protocol';
  return error;
}

function absolute(base, value) {
  if (!value) return '';
  try {
    return url.resolve(base, value);
  } catch (error) {
    return '';
  }
}

function readDevice(node, base) {
  var device = {};
  for (var i = 0; i < DEVICE_FIELDS.length; i++) device[DEVICE_FIELDS[i]] = node.value(DEVICE_FIELDS[i]);
  device.udn = device.UDN;
  if (device.presentationURL) device.presentationURL = absolute(base, device.presentationURL);
  device.icons = [];
  var icons = node.child('iconList');
  (icons ? icons.all('icon') : []).forEach(function (icon) {
    device.icons.push({
      mimetype: icon.value('mimetype'),
      width: parseInt(icon.value('width'), 10) || 0,
      height: parseInt(icon.value('height'), 10) || 0,
      depth: parseInt(icon.value('depth'), 10) || 0,
      url: absolute(base, icon.value('url')),
    });
  });
  device.services = [];
  var services = node.child('serviceList');
  (services ? services.all('service') : []).forEach(function (service) {
    device.services.push({
      serviceType: service.value('serviceType'),
      serviceId: service.value('serviceId'),
      SCPDURL: absolute(base, service.value('SCPDURL')),
      controlURL: absolute(base, service.value('controlURL')),
      eventSubURL: absolute(base, service.value('eventSubURL')),
    });
  });
  device.devices = [];
  var devices = node.child('deviceList');
  (devices ? devices.all('device') : []).forEach(function (child) {
    device.devices.push(readDevice(child, base));
  });
  return device;
}

/**
 * Reads a device description. `location` is the URL it was fetched from:
 * relative URLs are made absolute against `URLBase`, or `location` when the
 * document has none (UDA 1.1 and later drop URLBase). Returns `{ urlBase,
 * specVersion, device }`; `device` has the fields of the document
 * (`deviceType`, `friendlyName`, `manufacturer`, `modelName`, `UDN` and
 * `udn`, …), `icons`, `services` (`serviceType`, `serviceId`, `SCPDURL`,
 * `controlURL`, `eventSubURL`, all absolute) and embedded `devices`.
 */
function parseDescription(text, location) {
  var root = typeof text === 'string' ? xml.parse(text) : text;
  if (!root || root.local.toLowerCase() !== 'root') throw DescriptionError('not a UPnP device description');
  var node = root.child('device');
  if (!node) throw DescriptionError('the description has no device');
  var urlBase = root.value('URLBase');
  var base = urlBase && url.parse(urlBase) ? urlBase : location;
  if (!url.parse(base)) throw DescriptionError('the description has no base URL');
  var spec = root.child('specVersion');
  return {
    urlBase: url.format(url.parse(base)),
    specVersion: spec ? spec.value('major') + '.' + spec.value('minor') : '',
    device: readDevice(node, base),
  };
}

/** `urn:schemas-upnp-org:service:AVTransport:1` → `{ type: '…:AVTransport', version: 1 }`. */
function splitType(type) {
  var text = String(type || '');
  var match = /^(.*):(\d+)$/.exec(text);
  return match ? { type: match[1], version: parseInt(match[2], 10) } : { type: text, version: 0 };
}

/**
 * Whether `type` is the type `wanted`: the same up to the version; `wanted`
 * with a version also asks for at least that version (a version-2 service
 * answers what version 1 asks). Compared without regard to case.
 */
function typeMatches(type, wanted) {
  var have = splitType(type);
  var want = splitType(wanted);
  if (have.type.toLowerCase() !== want.type.toLowerCase()) return false;
  return want.version === 0 || have.version >= want.version;
}

/** The device itself and every embedded device, depth first. */
function allDevices(device) {
  var out = [];
  (function visit(node) {
    out.push(node);
    for (var i = 0; i < node.devices.length; i++) visit(node.devices[i]);
  })(device);
  return out;
}

/** The first device (itself or embedded) of this type; null when none. */
function findDevice(device, type) {
  var list = allDevices(device);
  for (var i = 0; i < list.length; i++) {
    if (typeMatches(list[i].deviceType, type)) return list[i];
  }
  return null;
}

/** The first service of this type in the device or its embedded devices: `{ service, device }`, or null. */
function findService(device, type) {
  var list = allDevices(device);
  for (var i = 0; i < list.length; i++) {
    for (var j = 0; j < list[i].services.length; j++) {
      if (typeMatches(list[i].services[j].serviceType, type)) return { service: list[i].services[j], device: list[i] };
    }
  }
  return null;
}

function number(text) {
  if (text === '') return null;
  var value = Number(text);
  return isNaN(value) ? null : value;
}

/**
 * Reads a service description. Returns `{ actions, variables }`: `actions`
 * by name, each `{ name, inputs: [{ name, variable }], outputs: [...] }` in the
 * order of the document (the order arguments must be sent in); `variables`
 * by name, each `{ name, dataType, defaultValue, sendEvents, allowed
 * (array or null), range ({ min, max, step } or null) }`.
 */
function parseScpd(text) {
  var root = typeof text === 'string' ? xml.parse(text) : text;
  if (!root || root.local.toLowerCase() !== 'scpd') throw DescriptionError('not a UPnP service description');
  var actions = {};
  var list = root.child('actionList');
  (list ? list.all('action') : []).forEach(function (node) {
    var action = { name: node.value('name'), inputs: [], outputs: [] };
    var args = node.child('argumentList');
    (args ? args.all('argument') : []).forEach(function (arg) {
      var entry = { name: arg.value('name'), variable: arg.value('relatedStateVariable') };
      if (arg.value('direction').toLowerCase() === 'out') action.outputs.push(entry);
      else action.inputs.push(entry);
    });
    if (action.name) actions[action.name] = action;
  });
  var variables = {};
  var table = root.child('serviceStateTable');
  (table ? table.all('stateVariable') : []).forEach(function (node) {
    var allowedList = node.child('allowedValueList');
    var range = node.child('allowedValueRange');
    var sendEvents = node.attr('sendEvents');
    var variable = {
      name: node.value('name'),
      dataType: node.value('dataType'),
      defaultValue: node.value('defaultValue'),
      sendEvents: sendEvents === null ? node.value('sendEventsAttribute') === 'yes' : sendEvents.toLowerCase() === 'yes',
      allowed: allowedList
        ? allowedList.all('allowedValue').map(function (value) {
            return value.value();
          })
        : null,
      range: range ? { min: number(range.value('minimum')), max: number(range.value('maximum')), step: number(range.value('step')) } : null,
    };
    if (variable.name) variables[variable.name] = variable;
  });
  return { actions: actions, variables: variables };
}

module.exports = {
  parseDescription: parseDescription,
  parseScpd: parseScpd,
  findDevice: findDevice,
  findService: findService,
  allDevices: allDevices,
  typeMatches: typeMatches,
  splitType: splitType,
};
