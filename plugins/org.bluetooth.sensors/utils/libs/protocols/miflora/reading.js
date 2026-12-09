// Xiaomi Flower Care (HHCC) realtime GATT reading. The monitor does not put
// the current sample in the advertisement: write A0 1F to the mode
// characteristic, then read the data characteristic. The bytes are
// temperature (signed 16-bit, tenths of a degree), illuminance (32-bit lux),
// moisture and conductivity. No other project's code is copied.

'use strict';

var ad = require('../ble-adv/ad.js');

var MODE_UUID = '00001a00-0000-1000-8000-00805f9b34fb';
var DATA_UUID = '00001a01-0000-1000-8000-00805f9b34fb';
var MODE = new Uint8Array([0xa0, 0x1f]);

function isFlora(data) {
  var name = ad.localName(data).toLowerCase();
  if (name.indexOf('flower care') === 0 || name.indexOf('flower mate') === 0) return true;
  var list = ad.structures(data);
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (item.type !== 0x02 && item.type !== 0x03) continue;
    for (var u = 0; u + 1 < item.value.length; u += 2) {
      if ((item.value[u] | (item.value[u + 1] << 8)) === 0x1204) return true;
    }
  }
  return false;
}

/** `{ temperature, illuminance, moisture, conductivity }` or null. */
function reading(data) {
  var bytes = data instanceof Uint8Array ? data : new Uint8Array(data || []);
  if (bytes.length < 10) return null;
  var temperature = bytes[0] | (bytes[1] << 8);
  if (temperature & 0x8000) temperature -= 0x10000;
  var illuminance = (bytes[3] | (bytes[4] << 8) | (bytes[5] << 16) | (bytes[6] << 24)) >>> 0;
  return {
    temperature: temperature / 10,
    illuminance: illuminance,
    moisture: bytes[7],
    conductivity: bytes[8] | (bytes[9] << 8),
  };
}

module.exports = {
  MODE_UUID: MODE_UUID,
  DATA_UUID: DATA_UUID,
  MODE: MODE,
  isFlora: isFlora,
  reading: reading,
};
