// Inkbird probes whose local name starts with ibs, sps or tps. The
// manufacturer data begins with a signed temperature in hundredths of a
// degree and an unsigned humidity in hundredths of a percent, little-endian.
// Values outside a probe's range are ignored so an unrelated advertisement
// with a similar name is not shown.

'use strict';

var ad = require('../ble-adv/ad.js');

function readSigned(data, offset) {
  var value = data[offset] | (data[offset + 1] << 8);
  return value >= 0x8000 ? value - 0x10000 : value;
}

/** `{ temperature, humidity }` or null. Humidity may be null. */
function parse(data) {
  var name = ad.localName(data).toLowerCase();
  if (name.indexOf('ibs') !== 0 && name.indexOf('sps') !== 0 && name.indexOf('tps') !== 0) return null;
  var blocks = ad.manufacturerData(data);
  for (var i = 0; i < blocks.length; i++) {
    var body = blocks[i].data;
    if (body.length < 2) continue;
    var temperature = readSigned(body, 0) / 100;
    if (temperature < -40 || temperature > 125) continue;
    var humidity = null;
    if (body.length >= 4) {
      var raw = body[2] | (body[3] << 8);
      if (raw <= 10000) humidity = raw / 100;
    }
    return { name: ad.localName(data), temperature: temperature, humidity: humidity };
  }
  return null;
}

module.exports = { parse: parse };
