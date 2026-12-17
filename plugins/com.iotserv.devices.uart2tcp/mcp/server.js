'use strict';

const frame = require('../utils/frame.js');

function fromHex(text) {
  const clean = String(text || '').replace(/\s+/g, '');
  if (!clean || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) return null;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function toHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
  }
  return out;
}

function exchangeTcp(endpoint, outBytes, waitMs) {
  return new Promise((resolve, reject) => {
    if (!endpoint.host || !endpoint.port) {
      return reject(new Error('Missing UART-to-TCP host or port.'));
    }
    if (typeof wx === 'undefined' || !wx || typeof wx.createTCPSocket !== 'function') {
      return reject(new Error('TCP sockets are not available in this MCP runtime.'));
    }
    const socket = wx.createTCPSocket();
    const chunks = [];
    let settled = false;
    let connected = false;
    let timer = null;

    function finish(err) {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { socket.close(); } catch (_) {}
      if (err) return reject(err);
      let total = 0;
      for (let i = 0; i < chunks.length; i++) total += chunks[i].length;
      const merged = new Uint8Array(total);
      let off = 0;
      for (let i = 0; i < chunks.length; i++) {
        merged.set(chunks[i], off);
        off += chunks[i].length;
      }
      resolve({
        sent_bytes: outBytes ? outBytes.length : 0,
        received_bytes: merged.length,
        text: merged.length ? frame.textOf(merged) : '',
        hex: merged.length ? toHex(merged.subarray(0, 1024)) : '',
      });
    }

    socket.onConnect(() => {
      connected = true;
      if (outBytes && outBytes.length > 0) {
        socket.write(outBytes.buffer.slice(outBytes.byteOffset, outBytes.byteOffset + outBytes.byteLength));
      }
      timer = setTimeout(() => finish(null), Math.max(50, Math.min(waitMs, 8000)));
    });
    socket.onMessage((res) => {
      const msg = res && (res.message != null ? res.message : res.data);
      if (msg instanceof ArrayBuffer) chunks.push(new Uint8Array(msg));
      else if (ArrayBuffer.isView(msg)) chunks.push(new Uint8Array(msg.buffer, msg.byteOffset, msg.byteLength));
      else if (typeof msg === 'string') chunks.push(frame.payload(msg));
    });
    socket.onError((res) => finish(new Error((res && res.errMsg) || 'UART TCP connection failed.')));
    socket.onClose(() => finish(connected ? null : new Error('UART TCP connection closed before opening.')));
    socket.connect({ address: endpoint.host, port: endpoint.port, timeout: 5 });
  });
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  if (name === 'send') {
    let bytes;
    if (args.hex === true) {
      bytes = fromHex(args.data);
      if (!bytes) throw new Error('data must be valid hex bytes when hex is true.');
    } else {
      const text = args.append_newline === true ? String(args.data || '') + '\r\n' : String(args.data || '');
      bytes = frame.payload(text);
    }
    const waitMs = typeof args.wait_ms === 'number' ? args.wait_ms : 800;
    return exchangeTcp(endpoint, bytes, waitMs);
  }
  if (name === 'read') {
    const waitMs = typeof args.wait_ms === 'number' ? args.wait_ms : 1000;
    return exchangeTcp(endpoint, null, waitMs);
  }
  throw new Error('Unknown tool "' + name + '".');
}

module.exports = { call };
