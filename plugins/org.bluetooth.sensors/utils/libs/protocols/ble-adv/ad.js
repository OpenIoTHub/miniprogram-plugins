// AD structures from a Bluetooth LE advertisement or scan response.
// Core Specification Supplement, Part A. No other project's code is copied.

'use strict';

/** `{ type, value }[]`. A truncated structure ends the list. */
function structures(data) {
  var out = [];
  var bytes = data instanceof Uint8Array ? data : new Uint8Array(data || []);
  var i = 0;
  while (i < bytes.length) {
    var length = bytes[i];
    if (length === 0) break;
    if (i + 1 + length > bytes.length) break;
    out.push({ type: bytes[i + 1], value: bytes.subarray(i + 2, i + 1 + length) });
    i += 1 + length;
  }
  return out;
}

/** 16-bit service data: uuid (number) → payload after the uuid. */
function serviceData16(data) {
  var out = [];
  var list = structures(data);
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (item.type !== 0x16 || item.value.length < 2) continue;
    out.push({ uuid: item.value[0] | (item.value[1] << 8), data: item.value.subarray(2) });
  }
  return out;
}

/** 128-bit service data. `uuid` is 16 bytes, little-endian as on the air. */
function serviceData128(data) {
  var out = [];
  var list = structures(data);
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (item.type !== 0x21 || item.value.length < 16) continue;
    out.push({ uuid: item.value.subarray(0, 16), data: item.value.subarray(16) });
  }
  return out;
}

/** Manufacturer data: company id → payload after the id. The first one wins. */
function manufacturerData(data) {
  var out = [];
  var list = structures(data);
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (item.type !== 0xff || item.value.length < 2) continue;
    out.push({ company: item.value[0] | (item.value[1] << 8), data: item.value.subarray(2) });
  }
  return out;
}

/** The complete local name, or the shortened one when that is all there is. */
function localName(data) {
  var list = structures(data);
  var shortened = '';
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (item.type !== 0x08 && item.type !== 0x09) continue;
    var text = '';
    for (var c = 0; c < item.value.length; c++) text += String.fromCharCode(item.value[c]);
    if (item.type === 0x09) return text;
    shortened = text;
  }
  return shortened;
}

function hexToBytes(text) {
  var clean = String(text).replace(/\s+/g, '');
  var out = new Uint8Array(clean.length / 2);
  for (var i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}

module.exports = {
  structures: structures,
  serviceData16: serviceData16,
  serviceData128: serviceData128,
  manufacturerData: manufacturerData,
  localName: localName,
  hexToBytes: hexToBytes,
};
