// Govee H5074 / H5075 manufacturer data (company 0xec88). The three bytes
// pack temperature in tenths of a degree and humidity in tenths of a
// percent: value = temperature * 1000 + humidity * 10, big-endian.

'use strict';

var ad = require('../ble-adv/ad.js');

var COMPANY = 0xec88;

/** `{ temperature, humidity, battery }` in °C, % and %, or null. */
function parse(data) {
  var blocks = ad.manufacturerData(data);
  for (var i = 0; i < blocks.length; i++) {
    var body = blocks[i].data;
    if (blocks[i].company !== COMPANY || body.length < 4 || body[0] !== 0x00) continue;
    var packed = (body[1] << 16) | (body[2] << 8) | body[3];
    var negative = (packed & 0x800000) !== 0;
    var magnitude = packed & 0x7fffff;
    var temperature = Math.floor(magnitude / 1000) / 10;
    var battery = body.length >= 5 && body[4] <= 100 ? body[4] : null;
    return {
      temperature: negative ? -temperature : temperature,
      humidity: (magnitude % 1000) / 10,
      battery: battery,
    };
  }
  return null;
}

module.exports = { parse: parse, COMPANY: COMPANY };
