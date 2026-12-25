'use strict';

const rfb = require('../utils/rfb.js');

const SPECIAL_KEYS = {
  backspace: 0xff08,
  tab: 0xff09,
  enter: 0xff0d,
  escape: 0xff1b,
  space: 0x0020,
  home: 0xff50,
  left: 0xff51,
  up: 0xff52,
  right: 0xff53,
  down: 0xff54,
  page_up: 0xff55,
  page_down: 0xff56,
  end: 0xff57,
  delete: 0xffff,
};

function withVnc(endpoint, password, action) {
  return new Promise((resolve, reject) => {
    if (!endpoint.host || !endpoint.port) return reject(new Error('Missing VNC host or port.'));
    if (typeof wx === 'undefined' || !wx || typeof wx.createTCPSocket !== 'function') {
      return reject(new Error('TCP sockets are not available in this MCP runtime.'));
    }
    const socket = wx.createTCPSocket();
    let settled = false;
    let acted = false;
    const timer = setTimeout(() => finish(new Error('VNC handshake timed out.')), 10000);

    function finish(err, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.close(); } catch (_) {}
      if (err) reject(err);
      else resolve(value);
    }

    function flush(session) {
      const out = session.takeOutput();
      if (out.length > 0) {
        socket.write(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength));
      }
    }

    function maybeRun() {
      if (acted || !session.ready) return;
      acted = true;
      try {
        const result = action(session);
        flush(session);
        setTimeout(() => finish(null, result), 120);
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)));
      }
    }

    const session = rfb.createSession({
      password: password || '',
      onResize: function () {
        maybeRun();
      },
      onError: function (err) {
        finish(err instanceof Error ? err : new Error(String(err)));
      },
    });

    socket.onMessage((res) => {
      if (res && res.message) {
        session.push(new Uint8Array(res.message));
        flush(session);
        maybeRun();
      }
    });
    socket.onError((res) => finish(new Error((res && res.errMsg) || 'VNC connection failed.')));
    socket.onClose(() => {
      if (!settled) finish(new Error('VNC server closed connection.'));
    });
    socket.connect({ address: endpoint.host, port: endpoint.port, timeout: 6 });
  });
}

function keysymOfChar(ch) {
  const code = ch.codePointAt(0);
  if (code === 0x0a || code === 0x0d) return 0xff0d;
  if (code === 0x09) return 0xff09;
  if (code >= 0x20 && code <= 0x7e) return code;
  if (code >= 0xa0 && code <= 0xff) return code;
  return 0x01000000 | code;
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  const password = args.password ? String(args.password) : '';

  if (name === 'get_info') {
    return withVnc(endpoint, password, (session) => ({
      name: session.name,
      width: session.width,
      height: session.height,
    }));
  }
  if (name === 'send_text') {
    const text = String(args.text || '');
    return withVnc(endpoint, password, (session) => {
      for (const ch of text) {
        const sym = keysymOfChar(ch);
        session.key(sym, true);
        session.key(sym, false);
      }
      if (args.enter === true) {
        session.key(SPECIAL_KEYS.enter, true);
        session.key(SPECIAL_KEYS.enter, false);
      }
      return { sent: text.length, enter: args.enter === true };
    });
  }
  if (name === 'send_key') {
    const key = String(args.key || '').toLowerCase();
    const sym = SPECIAL_KEYS[key];
    if (!sym) throw new Error('Unsupported key "' + key + '".');
    return withVnc(endpoint, password, (session) => {
      session.key(sym, true);
      session.key(sym, false);
      return { key: key };
    });
  }
  if (name === 'click') {
    const x = Number(args.x);
    const y = Number(args.y);
    const button = String(args.button || 'left').toLowerCase();
    const mask = button === 'right' ? 4 : button === 'middle' ? 2 : 1;
    return withVnc(endpoint, password, (session) => {
      session.pointer(x, y, mask);
      session.pointer(x, y, 0);
      return { x: x, y: y, button: button, desktop: { width: session.width, height: session.height } };
    });
  }
  if (name === 'set_clipboard') {
    const text = String(args.text || '');
    return withVnc(endpoint, password, (session) => {
      session.clipboard(text);
      return { length: text.length };
    });
  }
  throw new Error('Unknown tool "' + name + '".');
}

module.exports = { call };
