// Inkbird probes whose local name starts with ibs, sps or tps (e.g. IBS-TH / IBS-TH2).
// In the raw 0xFF manufacturer-specific AD structure, bytes 0..1 (where the BLE
// company ID normally sits) are signed temperature in hundredths of a degree LE,
// bytes 2..3 are unsigned humidity in hundredths of a percent LE, and byte 7 is
// battery percentage (0..100) in 9-byte frames. Verified against Home Assistant
// inkbird SPS_SERVICE_INFO fixture.

'use strict';

var ad = require('../ble-adv/ad.js');

function readSigned(data, offset) {
  var value = data[offset] | (data[offset + 1] << 8);
  return value >= 0x8000 ? value - 0x10000 : value;
}

/** `{ name, temperature, humidity, battery }` or null. Humidity and battery may be null. */
function parse(data) {
  var name = ad.localName(data).toLowerCase();
  if (name.indexOf('ibs') !== 0 && name.indexOf('sps') !== 0 && name.indexOf('tps') !== 0) return null;
  var items = ad.structures(data);
  for (var i = 0; i < items.length; i++) {
    if (items[i].type !== 0xff) continue;
    var body = items[i].value;
    if (body.length < 2) continue;
    var temperature = readSigned(body, 0) / 100;
    if (temperature < -40 || temperature > 125) continue;
    var humidity = null;
    if (body.length >= 4) {
      var raw = body[2] | (body[3] << 8);
      if (raw <= 10000) humidity = raw / 100;
    }
    var battery = body.length >= 8 && body[7] <= 100 ? body[7] : null;
    return { name: ad.localName(data), temperature: temperature, humidity: humidity, battery: battery };
  }
  return null;
}

module.exports = { parse: parse };
