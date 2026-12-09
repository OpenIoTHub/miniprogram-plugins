// The accessory database of GET /accessories as objects: accessories with
// their services and characteristics, types in the short form of types.js,
// and the value a characteristic accepts for a write (format, range, step).

'use strict';

var types = require('./types.js');

var C = types.CHARACTERISTIC;
var S = types.SERVICE;

function number(value) {
  return typeof value === 'number' && isFinite(value) ? value : null;
}

function Characteristic(aid, service, raw) {
  this.aid = aid;
  this.iid = raw.iid;
  this.key = aid + '.' + raw.iid;
  this.service = service;
  this.type = types.shortType(raw.type);
  this.perms = Array.isArray(raw.perms) ? raw.perms.slice() : [];
  this.format = typeof raw.format === 'string' ? raw.format : 'string';
  this.value = raw.value;
  this.unit = typeof raw.unit === 'string' ? raw.unit : null;
  this.minValue = number(raw.minValue);
  this.maxValue = number(raw.maxValue);
  this.minStep = number(raw.minStep);
  this.maxLen = number(raw.maxLen);
  this.validValues = Array.isArray(raw['valid-values']) ? raw['valid-values'].slice() : null;
  this.description = typeof raw.description === 'string' ? raw.description : '';
}

/** pr paired read, pw paired write, ev events (HAP table 6-4). */
Characteristic.prototype.can = function (perm) {
  return this.perms.indexOf(perm) >= 0;
};

/** `value` as this characteristic takes it: a boolean, an integer or a float within range and step, or a text. */
Characteristic.prototype.coerce = function (value) {
  if (this.format === 'bool') return value === true || value === 1 || value === '1' || value === 'true';
  if (this.format === 'string' || this.format === 'data' || this.format === 'tlv8') return value === null || value === undefined ? '' : String(value);
  var n = typeof value === 'boolean' ? (value ? 1 : 0) : Number(value);
  if (!isFinite(n)) n = this.minValue !== null ? this.minValue : 0;
  var integer = this.format !== 'float';
  if (this.minStep !== null && this.minStep > 0) {
    var base = this.minValue !== null ? this.minValue : 0;
    n = base + Math.round((n - base) / this.minStep) * this.minStep;
    n = Number(n.toFixed(6));
  }
  if (integer) n = Math.round(n);
  if (this.minValue !== null && n < this.minValue) n = this.minValue;
  if (this.maxValue !== null && n > this.maxValue) n = this.maxValue;
  return n;
};

function Service(accessory, raw) {
  this.accessory = accessory;
  this.aid = accessory.aid;
  this.iid = raw.iid;
  this.type = types.shortType(raw.type);
  this.primary = raw.primary === true;
  this.hidden = raw.hidden === true;
  this.linked = Array.isArray(raw.linked) ? raw.linked.slice() : [];
  this.characteristics = [];
  var list = Array.isArray(raw.characteristics) ? raw.characteristics : [];
  for (var i = 0; i < list.length; i++) {
    if (list[i] && typeof list[i].iid === 'number') this.characteristics.push(new Characteristic(accessory.aid, this, list[i]));
  }
}

/** The characteristic of this type, or null. */
Service.prototype.get = function (type) {
  var wanted = types.shortType(type);
  for (var i = 0; i < this.characteristics.length; i++) if (this.characteristics[i].type === wanted) return this.characteristics[i];
  return null;
};

Service.prototype.has = function (type) {
  return this.get(type) !== null;
};

/** The name the service gives itself (Configured Name, then Name), or ''. */
Service.prototype.name = function (values) {
  var named = this.get(C.CONFIGURED_NAME) || this.get(C.NAME);
  if (!named) return '';
  var value = values && Object.prototype.hasOwnProperty.call(values, named.key) ? values[named.key] : named.value;
  return typeof value === 'string' ? value.trim() : '';
};

function Accessory(raw) {
  this.aid = raw.aid;
  this.services = [];
  var list = Array.isArray(raw.services) ? raw.services : [];
  for (var i = 0; i < list.length; i++) {
    if (list[i] && typeof list[i].iid === 'number') this.services.push(new Service(this, list[i]));
  }
  var info = this.service(S.ACCESSORY_INFORMATION);
  function text(type) {
    var c = info ? info.get(type) : null;
    return c && typeof c.value === 'string' ? c.value.trim() : '';
  }
  this.info = {
    name: text(C.NAME),
    manufacturer: text(C.MANUFACTURER),
    model: text(C.MODEL),
    serialNumber: text(C.SERIAL_NUMBER),
    firmware: text(C.FIRMWARE_REVISION),
    hardware: text(C.HARDWARE_REVISION),
  };
}

/** The first service of this type, or null. */
Accessory.prototype.service = function (type) {
  var wanted = types.shortType(type);
  for (var i = 0; i < this.services.length; i++) if (this.services[i].type === wanted) return this.services[i];
  return null;
};

/**
 * The database: `{ accessories, characteristics }`, `characteristics` by
 * "aid.iid". `list` is the `accessories` member of GET /accessories.
 */
function parse(list) {
  var accessories = [];
  var characteristics = {};
  for (var i = 0; i < list.length; i++) {
    if (!list[i] || typeof list[i].aid !== 'number') continue;
    var accessory = new Accessory(list[i]);
    accessories.push(accessory);
    for (var s = 0; s < accessory.services.length; s++) {
      var chars = accessory.services[s].characteristics;
      for (var c = 0; c < chars.length; c++) characteristics[chars[c].key] = chars[c];
    }
  }
  return { accessories: accessories, characteristics: characteristics };
}

module.exports = {
  parse: parse,
  Accessory: Accessory,
  Service: Service,
  Characteristic: Characteristic,
};
