'use strict';

const sshClient = require('../utils/client.js');

function stripAnsi(text) {
  return String(text || '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
    .replace(/\r/g, '');
}

function readBanner(endpoint) {
  return new Promise((resolve, reject) => {
    if (!endpoint.host || !endpoint.port) return reject(new Error('Missing SSH host or port.'));
    if (typeof wx === 'undefined' || !wx || typeof wx.createTCPSocket !== 'function') {
      return reject(new Error('TCP sockets are not available in this MCP runtime.'));
    }
    const socket = wx.createTCPSocket();
    let text = '';
    let settled = false;
    const timer = setTimeout(() => finish(new Error('Timed out waiting for SSH banner.')), 5000);

    function finish(err, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.close(); } catch (_) {}
      if (err) reject(err);
      else resolve(value);
    }

    socket.onMessage((res) => {
      const bytes = new Uint8Array(res && res.message ? res.message : 0);
      for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
      const nl = text.indexOf('\n');
      if (nl >= 0) {
        finish(null, { banner: text.slice(0, nl).trim() });
      }
    });
    socket.onError((res) => finish(new Error((res && res.errMsg) || 'SSH connection failed.')));
    socket.onClose(() => finish(new Error('SSH server closed connection before banner.')));
    socket.connect({ address: endpoint.host, port: endpoint.port, timeout: 5 });
  });
}

function runCommand(endpoint, username, password, command, waitMs) {
  return new Promise((resolve, reject) => {
    if (!endpoint.host || !endpoint.port) return reject(new Error('Missing SSH host or port.'));
    if (typeof wx === 'undefined' || !wx || typeof wx.createTCPSocket !== 'function') {
      return reject(new Error('TCP sockets are not available in this MCP runtime.'));
    }
    const socket = wx.createTCPSocket();
    let output = '';
    let settled = false;
    let client = null;
    let collectTimer = null;
    let checkInterval = null;
    const hardTimer = setTimeout(() => finish(new Error('SSH command timed out.')), 20000);

    function finish(err) {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      if (collectTimer) clearTimeout(collectTimer);
      if (checkInterval) clearInterval(checkInterval);
      try { if (client) client.close(); } catch (_) {}
      try { socket.close(); } catch (_) {}
      if (err) return reject(err);
      const cleaned = stripAnsi(output).trim();
      resolve({
        command: command,
        output: cleaned.length > 8000 ? cleaned.slice(-8000) : cleaned,
      });
    }

    client = sshClient.createClient({
      username: username,
      password: password,
      cols: 120,
      rows: 40,
      write: function (bytes) {
        socket.write(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      },
      onData: function (text) {
        output += text;
      },
      onReady: function () {
        const marker = '__OIH_DONE__';
        // Split the marker in the sent command so PTY echo does not falsely match before execution completes.
        client.send(command + '; printf "\\n%s%s\\n" "__OIH_" "DONE__"\n');
        const budget = Math.max(500, Math.min(waitMs || 2500, 12000));
        checkInterval = setInterval(() => {
          if (output.indexOf(marker) >= 0) {
            clearInterval(checkInterval);
            checkInterval = null;
            output = output.split(marker)[0];
            finish(null);
          }
        }, 120);
        collectTimer = setTimeout(() => {
          if (checkInterval) {
            clearInterval(checkInterval);
            checkInterval = null;
          }
          finish(null);
        }, budget);
      },
      onError: function (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      },
      onClose: function () {
        if (!settled) finish(null);
      },
    });

    socket.onConnect(() => client.start());
    socket.onMessage((res) => {
      if (res && res.message) client.receive(new Uint8Array(res.message));
    });
    socket.onError((res) => finish(new Error((res && res.errMsg) || 'SSH socket error.')));
    socket.onClose(() => {
      if (!settled) finish(new Error('SSH connection closed.'));
    });
    socket.connect({ address: endpoint.host, port: endpoint.port, timeout: 8 });
  });
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  if (name === 'get_banner') return readBanner(endpoint);
  if (name === 'run_command') {
    const username = String(args.username || '').trim();
    const password = String(args.password || '');
    const command = String(args.command || '').trim();
    if (!username) throw new Error('username is required.');
    if (!command) throw new Error('command is required.');
    return runCommand(endpoint, username, password, command, args.wait_ms);
  }
  throw new Error('Unknown tool "' + name + '".');
}

module.exports = { call };
