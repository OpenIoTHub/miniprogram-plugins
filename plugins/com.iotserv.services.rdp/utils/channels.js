'use strict';

// Mainstream RDP Virtual Channel subsystem:
// 1. Static Virtual Channel chunking / reassembly ([MS-RDPBCGR] 2.2.6.1)
// 2. cliprdr ([MS-RDPECLIP]) — Bidirectional Unicode / ASCII Clipboard Synchronization
// 3. drdynvc ([MS-RDPEDYC]) + DisplayControl ([MS-RDPEDISP]) — Live Dynamic Resolution Resize

const cryptoFast = require('./crypto_fast.js');

const CHANNEL_CHUNK_LENGTH = 1600;
const CHANNEL_FLAG_FIRST = 0x00000001;
const CHANNEL_FLAG_LAST = 0x00000002;
const CHANNEL_FLAG_SHOW_PROTOCOL = 0x00000010;

//CS_NET channel option flags
const CHANNEL_OPTION_INITIALIZED = 0x80000000;
const CHANNEL_OPTION_ENCRYPT_RDP = 0x40000000;
const CHANNEL_OPTION_COMPRESS_RDP = 0x00800000;
const CHANNEL_OPTION_SHOW_PROTOCOL = 0x00200000;

// cliprdr constants ([MS-RDPECLIP])
const CB_MONITOR_READY = 0x0001;
const CB_FORMAT_LIST = 0x0002;
const CB_FORMAT_LIST_RESPONSE = 0x0003;
const CB_FORMAT_DATA_REQUEST = 0x0004;
const CB_FORMAT_DATA_RESPONSE = 0x0005;
const CB_CLIP_CAPS = 0x0007;

const CB_RESPONSE_OK = 0x0001;
const CB_RESPONSE_FAIL = 0x0002;
const CB_CAPSTYPE_GENERAL = 0x0001;
const CB_CAPS_VERSION_2 = 0x00000002;
const CB_USE_LONG_FORMAT_NAMES = 0x00000002;

const CF_TEXT = 1;
const CF_OEMTEXT = 7;
const CF_UNICODETEXT = 13;

const DISP_CHANNEL_NAME = 'Microsoft::Windows::RDS::DisplayControl';

function readU16LE(b, o) {
  return b[o] | (b[o + 1] << 8);
}

function readU32LE(b, o) {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}

function writeU16LE(b, o, v) {
  b[o] = v & 0xff;
  b[o + 1] = (v >>> 8) & 0xff;
}

function writeU32LE(b, o, v) {
  b[o] = v & 0xff;
  b[o + 1] = (v >>> 8) & 0xff;
  b[o + 2] = (v >>> 16) & 0xff;
  b[o + 3] = (v >>> 24) & 0xff;
}

function buildClipPdu(msgType, msgFlags, body) {
  const payload = body || new Uint8Array(0);
  const out = new Uint8Array(8 + payload.length);
  writeU16LE(out, 0, msgType);
  writeU16LE(out, 2, msgFlags);
  writeU32LE(out, 4, payload.length);
  if (payload.length > 0) out.set(payload, 8);
  return out;
}

function readVarIntLE(buf, offset, cbCode) {
  if (cbCode === 0) return { value: buf[offset], size: 1 };
  if (cbCode === 1) return { value: readU16LE(buf, offset), size: 2 };
  return { value: readU32LE(buf, offset), size: 4 };
}

function encodeVarIntLE(value) {
  if (value <= 0xff) return { cb: 0, bytes: Uint8Array.of(value & 0xff) };
  if (value <= 0xffff) {
    const b = new Uint8Array(2);
    writeU16LE(b, 0, value);
    return { cb: 1, bytes: b };
  }
  const b = new Uint8Array(4);
  writeU32LE(b, 0, value);
  return { cb: 2, bytes: b };
}

function createChannelManager(options) {
  const opts = options || {};
  const sendChannelChunk = opts.onSendChunk || function () {};
  const onClipboard = opts.onClipboard || function () {};

  const definitions = [
    {
      name: 'cliprdr',
      options: (CHANNEL_OPTION_INITIALIZED | CHANNEL_OPTION_ENCRYPT_RDP | CHANNEL_OPTION_COMPRESS_RDP | CHANNEL_OPTION_SHOW_PROTOCOL) >>> 0,
      showProtocol: true,
    },
    {
      name: 'drdynvc',
      options: (CHANNEL_OPTION_INITIALIZED | CHANNEL_OPTION_ENCRYPT_RDP | CHANNEL_OPTION_COMPRESS_RDP) >>> 0,
      showProtocol: false,
    },
  ];

  const idByName = Object.create(null);
  const defById = Object.create(null);
  const reassembly = Object.create(null);

  // cliprdr state
  let clipLongNames = false;
  let clipReady = false;
  let localClipboardText = '';
  let pendingRemoteFormat = 0;

  // drdynvc / DisplayControl state
  let dispChannelId = null;
  let dispReady = false;
  let pendingResize = null;

  function bindServerChannelIds(channelIds) {
    for (let i = 0; i < definitions.length && i < channelIds.length; i++) {
      const id = channelIds[i];
      if (id > 0) {
        idByName[definitions[i].name] = id;
        defById[id] = definitions[i];
      }
    }
  }

  function joinedChannelIds() {
    const out = [];
    for (let i = 0; i < definitions.length; i++) {
      const id = idByName[definitions[i].name];
      if (id > 0) out.push(id);
    }
    return out;
  }

  function sendOnChannel(name, fullPayload) {
    const channelId = idByName[name];
    if (!channelId) return false;
    const def = defById[channelId];
    const baseFlags = def && def.showProtocol ? CHANNEL_FLAG_SHOW_PROTOCOL : 0;
    const totalLen = fullPayload.length;

    if (totalLen === 0) {
      const pkt = new Uint8Array(8);
      writeU32LE(pkt, 0, 0);
      writeU32LE(pkt, 4, (baseFlags | CHANNEL_FLAG_FIRST | CHANNEL_FLAG_LAST) >>> 0);
      sendChannelChunk(channelId, pkt);
      return true;
    }

    for (let off = 0; off < totalLen; off += CHANNEL_CHUNK_LENGTH) {
      const end = Math.min(totalLen, off + CHANNEL_CHUNK_LENGTH);
      const slice = fullPayload.subarray(off, end);
      let flags = baseFlags;
      if (off === 0) flags |= CHANNEL_FLAG_FIRST;
      if (end === totalLen) flags |= CHANNEL_FLAG_LAST;
      const pkt = new Uint8Array(8 + slice.length);
      writeU32LE(pkt, 0, totalLen);
      writeU32LE(pkt, 4, flags >>> 0);
      pkt.set(slice, 8);
      sendChannelChunk(channelId, pkt);
    }
    return true;
  }

  // ------------------------------------------------------------ cliprdr

  function buildFormatListBody(hasText) {
    if (!hasText) return new Uint8Array(0);
    if (clipLongNames) {
      // Two entries: CF_UNICODETEXT (13) + "\0" (2B), CF_TEXT (1) + "\0" (2B)
      const buf = new Uint8Array(12);
      writeU32LE(buf, 0, CF_UNICODETEXT);
      writeU32LE(buf, 6, CF_TEXT);
      return buf;
    }
    // Short format names: 36 bytes per entry
    const buf = new Uint8Array(72);
    writeU32LE(buf, 0, CF_UNICODETEXT);
    writeU32LE(buf, 36, CF_TEXT);
    return buf;
  }

  function parseServerFormats(body) {
    const ids = [];
    let pos = 0;
    // Short names are fixed 36-byte entries; anything else is the long form.
    if (clipLongNames || body.length % 36 !== 0) {
      while (pos + 4 <= body.length) {
        const fmtId = readU32LE(body, pos);
        pos += 4;
        while (pos + 1 < body.length) {
          const ch = body[pos] | (body[pos + 1] << 8);
          pos += 2;
          if (ch === 0) break;
        }
        ids.push(fmtId);
      }
    } else {
      while (pos + 36 <= body.length) {
        ids.push(readU32LE(body, pos));
        pos += 36;
      }
    }
    return ids;
  }

  function handleCliprdr(pdu) {
    if (pdu.length < 8) return;
    const msgType = readU16LE(pdu, 0);
    const msgFlags = readU16LE(pdu, 2);
    const dataLen = readU32LE(pdu, 4);
    const body = pdu.subarray(8, Math.min(pdu.length, 8 + dataLen));

    if (msgType === CB_CLIP_CAPS) {
      if (body.length >= 16) {
        const generalFlags = readU32LE(body, 12);
        clipLongNames = (generalFlags & CB_USE_LONG_FORMAT_NAMES) !== 0;
      }
      return;
    }

    if (msgType === CB_MONITOR_READY) {
      clipReady = true;
      // 1. Send Client Capabilities
      const capsBody = new Uint8Array(16);
      writeU16LE(capsBody, 0, 1); // cCapabilitiesSets = 1
      writeU16LE(capsBody, 4, CB_CAPSTYPE_GENERAL);
      writeU16LE(capsBody, 6, 12); // lengthCapability = 12
      writeU32LE(capsBody, 8, CB_CAPS_VERSION_2);
      writeU32LE(capsBody, 12, CB_USE_LONG_FORMAT_NAMES);
      sendOnChannel('cliprdr', buildClipPdu(CB_CLIP_CAPS, 0, capsBody));

      // 2. Send initial Format List (required by Windows to enable clipboard sync)
      sendOnChannel('cliprdr', buildClipPdu(CB_FORMAT_LIST, 0, buildFormatListBody(localClipboardText.length > 0)));
      return;
    }

    if (msgType === CB_FORMAT_LIST) {
      const formats = parseServerFormats(body);
      sendOnChannel('cliprdr', buildClipPdu(CB_FORMAT_LIST_RESPONSE, CB_RESPONSE_OK, null));

      let wanted = 0;
      if (formats.indexOf(CF_UNICODETEXT) >= 0) wanted = CF_UNICODETEXT;
      else if (formats.indexOf(CF_TEXT) >= 0) wanted = CF_TEXT;
      else if (formats.indexOf(CF_OEMTEXT) >= 0) wanted = CF_OEMTEXT;

      if (wanted !== 0) {
        pendingRemoteFormat = wanted;
        const req = new Uint8Array(4);
        writeU32LE(req, 0, wanted);
        sendOnChannel('cliprdr', buildClipPdu(CB_FORMAT_DATA_REQUEST, 0, req));
      }
      return;
    }

    if (msgType === CB_FORMAT_DATA_RESPONSE) {
      if ((msgFlags & CB_RESPONSE_OK) === 0 || !body.length) return;
      let text = '';
      if (pendingRemoteFormat === CF_UNICODETEXT) {
        text = cryptoFast.utf16leDecode(body);
      } else {
        let end = body.indexOf(0);
        if (end < 0) end = body.length;
        text = cryptoFast.utf8Decode(body.subarray(0, end));
      }
      text = text.replace(/\r\n/g, '\n');
      if (text.length > 0) onClipboard(text);
      return;
    }

    if (msgType === CB_FORMAT_DATA_REQUEST) {
      if (body.length < 4) return;
      const reqFmt = readU32LE(body, 0);
      const crlfText = localClipboardText.replace(/\r?\n/g, '\r\n');
      if (reqFmt === CF_UNICODETEXT) {
        const encoded = cryptoFast.utf16leEncode(crlfText + '\0');
        sendOnChannel('cliprdr', buildClipPdu(CB_FORMAT_DATA_RESPONSE, CB_RESPONSE_OK, encoded));
      } else if (reqFmt === CF_TEXT || reqFmt === CF_OEMTEXT) {
        const encoded = cryptoFast.utf8Encode(crlfText + '\0');
        sendOnChannel('cliprdr', buildClipPdu(CB_FORMAT_DATA_RESPONSE, CB_RESPONSE_OK, encoded));
      } else {
        sendOnChannel('cliprdr', buildClipPdu(CB_FORMAT_DATA_RESPONSE, CB_RESPONSE_FAIL, null));
      }
    }
  }

  function sendClipboard(text) {
    localClipboardText = String(text || '');
    if (!clipReady) return false;
    return sendOnChannel('cliprdr', buildClipPdu(CB_FORMAT_LIST, 0, buildFormatListBody(true)));
  }

  // ------------------------------------------------------------ drdynvc & DisplayControl ([MS-RDPEDISP])

  function sendDisplayResize(width, height, desktopScale, deviceScale) {
    let w = Math.max(200, Math.min(8192, width | 0));
    if (w & 1) w -= 1; // [MS-RDPEDISP] requires even monitor width!
    const h = Math.max(200, Math.min(8192, height | 0));
    const scale = desktopScale >= 100 && desktopScale <= 500 ? desktopScale | 0 : 100;
    const device = deviceScale === 140 || deviceScale === 180 ? deviceScale : 100;

    if (!dispReady || dispChannelId === null) {
      pendingResize = { w, h, scale, device };
      return false;
    }

    const pdu = new Uint8Array(56);
    writeU32LE(pdu, 0, 0x00000002); // DISPLAYCONTROL_PDU_TYPE_MONITOR_LAYOUT
    writeU32LE(pdu, 4, 56);         // Length
    writeU32LE(pdu, 8, 40);         // MonitorLayoutSize
    writeU32LE(pdu, 12, 1);         // NumMonitors = 1
    writeU32LE(pdu, 16, 0x00000001); // DISPLAYCONTROL_MONITOR_PRIMARY
    writeU32LE(pdu, 20, 0);         // Left
    writeU32LE(pdu, 24, 0);         // Top
    writeU32LE(pdu, 28, w);         // Width
    writeU32LE(pdu, 32, h);         // Height
    writeU32LE(pdu, 36, Math.round((w * 25.4 * 100) / (96 * scale)));
    writeU32LE(pdu, 40, Math.round((h * 25.4 * 100) / (96 * scale)));
    writeU32LE(pdu, 44, 0);         // Orientation = Landscape
    writeU32LE(pdu, 48, scale);     // DesktopScaleFactor
    writeU32LE(pdu, 52, device);    // DeviceScaleFactor

    const cid = encodeVarIntLE(dispChannelId);
    const frame = new Uint8Array(1 + cid.bytes.length + pdu.length);
    frame[0] = 0x30 | cid.cb; // Cmd = DATA (0x03)
    frame.set(cid.bytes, 1);
    frame.set(pdu, 1 + cid.bytes.length);
    return sendOnChannel('drdynvc', frame);
  }

  function handleDrdynvc(pdu) {
    if (pdu.length < 1) return;
    const hdr = pdu[0];
    const cmd = (hdr >>> 4) & 0x0f;
    const cbId = hdr & 0x03;

    if (cmd === 0x05) {
      // DYNVC_CAPS_VERSION -> reply Version 2
      const resp = Uint8Array.of(0x50, 0x00, 0x02, 0x00);
      sendOnChannel('drdynvc', resp);
      return;
    }

    if (cmd === 0x01) {
      // CREATE_REQUEST_PDU
      const parsed = readVarIntLE(pdu, 1, cbId);
      const chId = parsed.value;
      let end = 1 + parsed.size;
      while (end < pdu.length && pdu[end] !== 0) end++;
      const chName = cryptoFast.utf8Decode(pdu.subarray(1 + parsed.size, end));

      const cid = encodeVarIntLE(chId);
      const resp = new Uint8Array(1 + cid.bytes.length + 4);
      resp[0] = 0x10 | cid.cb;
      resp.set(cid.bytes, 1);

      if (chName === DISP_CHANNEL_NAME) {
        dispChannelId = chId;
        writeU32LE(resp, 1 + cid.bytes.length, 0x00000000); // S_OK
      } else {
        writeU32LE(resp, 1 + cid.bytes.length, 0xc0000001); // Unsupported DVC
      }
      sendOnChannel('drdynvc', resp);
      return;
    }

    if (cmd === 0x02 || cmd === 0x03) {
      // DATA_FIRST (0x02) or DATA (0x03)
      let pos = 1;
      const parsedId = readVarIntLE(pdu, pos, cbId);
      pos += parsedId.size;
      if (cmd === 0x02) {
        const sp = (hdr >>> 2) & 0x03;
        const parsedLen = readVarIntLE(pdu, pos, sp);
        pos += parsedLen.size;
      }
      if (parsedId.value === dispChannelId && pos + 8 <= pdu.length) {
        const dispType = readU32LE(pdu, pos);
        if (dispType === 0x00000005) {
          // DISPLAYCONTROL_CAPS_PDU
          dispReady = true;
          if (pendingResize) {
            const req = pendingResize;
            pendingResize = null;
            sendDisplayResize(req.w, req.h, req.scale, req.device);
          }
        }
      }
      return;
    }

    if (cmd === 0x04) {
      // CLOSE_REQUEST_PDU
      const parsed = readVarIntLE(pdu, 1, cbId);
      if (parsed.value === dispChannelId) {
        dispChannelId = null;
        dispReady = false;
      }
      const cid = encodeVarIntLE(parsed.value);
      const resp = new Uint8Array(1 + cid.bytes.length);
      resp[0] = 0x40 | cid.cb;
      resp.set(cid.bytes, 1);
      sendOnChannel('drdynvc', resp);
    }
  }

  // ------------------------------------------------------------ Incoming Chunk Router

  function handleChannelChunk(channelId, chunk) {
    const def = defById[channelId];
    if (!def || chunk.length < 8) return;

    const flags = readU32LE(chunk, 4);
    const body = chunk.subarray(8);

    let fullPayload;
    if ((flags & CHANNEL_FLAG_FIRST) && (flags & CHANNEL_FLAG_LAST)) {
      delete reassembly[channelId];
      fullPayload = body;
    } else {
      if (flags & CHANNEL_FLAG_FIRST) {
        reassembly[channelId] = [new Uint8Array(body)];
      } else if (reassembly[channelId]) {
        reassembly[channelId].push(new Uint8Array(body));
      } else {
        return;
      }
      if ((flags & CHANNEL_FLAG_LAST) === 0) return;
      fullPayload = cryptoFast.concatBytes(reassembly[channelId]);
      delete reassembly[channelId];
    }

    if (def.name === 'cliprdr') handleCliprdr(fullPayload);
    else if (def.name === 'drdynvc') handleDrdynvc(fullPayload);
  }

  return {
    definitions,
    bindServerChannelIds,
    joinedChannelIds,
    handleChannelChunk,
    sendClipboard,
    sendDisplayResize,
    get clipboardReady() { return clipReady; },
    get displayControlReady() { return dispReady; },
  };
}

module.exports = {
  CHANNEL_CHUNK_LENGTH,
  CHANNEL_FLAG_FIRST,
  CHANNEL_FLAG_LAST,
  CHANNEL_FLAG_SHOW_PROTOCOL,
  CB_MONITOR_READY,
  CB_FORMAT_LIST,
  CB_FORMAT_LIST_RESPONSE,
  CB_FORMAT_DATA_REQUEST,
  CB_FORMAT_DATA_RESPONSE,
  CB_CLIP_CAPS,
  CF_TEXT,
  CF_UNICODETEXT,
  createChannelManager,
};
