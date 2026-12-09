// ZDO payloads the coordinator delivers on profile 0. A device announce
// (cluster 0x0013) is a sequence, the network address, the EUI-64 and one
// capability byte. Written from the Zigbee specification. No client library
// is copied.

'use strict';

var DEVICE_ANNOUNCE = 0x0013;
var HEX = '0123456789abcdef';

function hexByte(value) {
  return HEX.charAt((value >> 4) & 15) + HEX.charAt(value & 15);
}

/** `{ sequence, nwk, eui, capability }` or null. `eui` is 16 hex digits, most significant byte first. */
function deviceAnnounce(message) {
  if (!message || message.length < 12) return null;
  var eui = '';
  for (var i = 10; i >= 3; i--) eui += hexByte(message[i]);
  return {
    sequence: message[0],
    nwk: message[1] | (message[2] << 8),
    eui: eui,
    capability: message[11],
  };
}

module.exports = {
  DEVICE_ANNOUNCE: DEVICE_ANNOUNCE,
  deviceAnnounce: deviceAnnounce,
};
