'use strict';

const bytes = require('../utils/bytes.js');

function probeTcp(endpoint, payload, waitMs) {
  return new Promise((resolve, reject) => {
    if (!endpoint.host || !endpoint.port) {
      return reject(new Error('This endpoint has no TCP address.'));
    }
    if (typeof wx === 'undefined' || !wx || typeof wx.createTCPSocket !== 'function') {
      return reject(new Error('TCP sockets are not available in this MCP runtime.'));
    }
    const started = Date.now();
    const socket = wx.createTCPSocket();
    const chunks = [];
    let connected = false;
    let settled = false;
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
        reachable: connected,
        latency_ms: Date.now() - started,
        received_bytes: merged.length,
        received: merged.length ? bytes.describe(merged.subarray(0, 4096)) : '',
      });
    }

    socket.onConnect(() => {
      connected = true;
      if (payload && payload.length > 0) {
        socket.write(bytes.toArrayBuffer(payload));
      }
      timer = setTimeout(() => finish(null), Math.max(50, Math.min(waitMs, 5000)));
    });
    socket.onMessage((res) => {
      const data = bytes.of(res && res.message);
      if (data.length > 0) chunks.push(data);
    });
    socket.onError((res) => finish(new Error((res && res.errMsg) || 'TCP connection failed.')));
    socket.onClose(() => finish(connected ? null : new Error('TCP connection closed before opening.')));
    socket.connect({ address: endpoint.host, port: endpoint.port, timeout: 5 });
  });
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  if (name === 'get_endpoint_info') {
    return {
      id: endpoint.id || '',
      name: endpoint.name || '',
      host: endpoint.remoteHost || endpoint.host || '',
      port: endpoint.remotePort || endpoint.port || 0,
      origin: endpoint.origin || 'lan',
      protocol: endpoint.protocol || 'tcp',
      model: endpoint.model || null,
      mdns_type: endpoint.mdnsType || null,
      txt: endpoint.txt || {},
    };
  }
  if (name === 'http_request') {
    const method = String(args.method || 'GET').toUpperCase();
    let path = String(args.path || '/').trim();
    if (!path.startsWith('/')) path = '/' + path;
    const req = {
      method: method,
      path: path,
      checkStatus: false,
      timeoutMs: 8000,
    };
    if (args.content_type) {
      req.headers = { 'Content-Type': String(args.content_type) };
    }
    if (args.body !== undefined && args.body !== '' && method !== 'GET' && method !== 'HEAD') {
      req.rawBody = String(args.body);
    }
    const started = Date.now();
    const res = await oih.http(req);
    const body = String(res.body || '');
    return {
      status: res.status,
      latency_ms: Date.now() - started,
      headers: res.headers || {},
      body: body.length > 8192 ? body.slice(0, 8192) + '…' : body,
      truncated: body.length > 8192,
    };
  }
  if (name === 'tcp_probe') {
    let payload = null;
    if (args.payload !== undefined && args.payload !== '') {
      if (args.hex === true) {
        payload = bytes.fromHex(String(args.payload));
        if (!payload) throw new Error('payload must be valid hexadecimal bytes when hex is true.');
      } else {
        const text = args.append_newline === true ? String(args.payload) + '\n' : String(args.payload);
        payload = bytes.fromText(text);
      }
    }
    const waitMs = typeof args.wait_ms === 'number' ? args.wait_ms : 800;
    return probeTcp(endpoint, payload, waitMs);
  }
  throw new Error('Unknown tool "' + name + '".');
}

module.exports = { call };
