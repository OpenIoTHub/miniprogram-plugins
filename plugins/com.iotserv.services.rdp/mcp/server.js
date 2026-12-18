'use strict';

// MCP tools of the RDP mini program. Neither tool opens a desktop session:
// get_info stops after the TLS handshake, check_credentials after Network
// Level Authentication (CredSSP), so nobody's console session is taken over.

const rdp = require('../utils/rdp.js');
const tlsMod = require('../utils/tls.js');
const ntlm = require('../utils/ntlm_credssp.js');

const PROTOCOL_NAMES = { 0: 'RDP', 1: 'TLS', 2: 'NLA', 3: 'NLA' };

function negotiate(endpoint, args, withCredentials) {
  return new Promise((resolve, reject) => {
    if (!endpoint || !endpoint.host || !endpoint.port) return reject(new Error('Missing RDP host or port.'));
    if (typeof wx === 'undefined' || !wx || typeof wx.createTCPSocket !== 'function') {
      return reject(new Error('TCP sockets are not available in this MCP runtime.'));
    }
    const socket = wx.createTCPSocket();
    const result = { host: endpoint.remoteHost || endpoint.host, port: endpoint.remotePort || endpoint.port, reachable: false };
    let settled = false;
    let buffer = new Uint8Array(0);
    let tls = null;
    let credssp = null;
    const timer = setTimeout(() => finish(new Error('The RDP server did not answer in time.')), withCredentials ? 20000 : 10000);

    function finish(err, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.close(); } catch (_) { /* closed */ }
      if (err) reject(err);
      else resolve(value);
    }

    function write(bytes) {
      socket.write(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    }

    function onConfirm(pdu) {
      result.reachable = true;
      const confirm = rdp.parseConnectionConfirm(pdu);
      if (confirm.failure !== undefined) {
        result.security = confirm.failure === 2 ? 'RDP' : 'unknown';
        result.negotiation_failure = confirm.failure;
        if (withCredentials) {
          result.valid = null;
          result.reason = 'The server does not use Network Level Authentication; credentials can only be checked by signing in.';
        }
        finish(null, result);
        return;
      }
      result.security = PROTOCOL_NAMES[confirm.selected] || ('0x' + confirm.selected.toString(16));
      result.nla = (confirm.selected & 2) !== 0;
      if (confirm.selected === 0) {
        if (withCredentials) {
          result.valid = null;
          result.reason = 'The server uses Standard RDP Security; credentials can only be checked by signing in.';
        }
        finish(null, result);
        return;
      }
      tls = tlsMod.createTlsClient({
        onSend: write,
        onHandshake(info) {
          result.cipher_suite = info.cipherSuite;
          result.certificate = {
            subject: info.certificate.subjectCommonName,
            issuer: info.certificate.issuerCommonName,
            sha256: info.certificate.fingerprintSha256,
            self_signed: info.certificate.subjectCommonName === info.certificate.issuerCommonName,
          };
          if (!withCredentials) {
            finish(null, result);
            return;
          }
          if (!result.nla) {
            result.valid = null;
            result.reason = 'The server does not use Network Level Authentication; credentials can only be checked by signing in.';
            finish(null, result);
            return;
          }
          credssp = ntlm.createCredSspClient({
            subjectPublicKey: info.certificate.subjectPublicKey,
            username: args.username,
            domain: args.domain || '',
            password: args.password,
            onSend(bytes) { tls.write(bytes); },
            onSuccess() {
              result.valid = true;
              finish(null, result);
            },
            onError(err) {
              result.valid = false;
              result.reason = err.message;
              finish(null, result);
            },
          });
          credssp.start();
        },
        onData(data) { if (credssp) credssp.push(data); },
        onError(err) { finish(new Error('TLS: ' + err.message)); },
      });
      tls.start();
    }

    socket.onConnect(() => write(rdp.buildConnectionRequest(args.username || '', 3)));
    socket.onMessage((res) => {
      const chunk = new Uint8Array(res.message);
      if (tls) {
        tls.push(chunk);
        return;
      }
      const merged = new Uint8Array(buffer.length + chunk.length);
      merged.set(buffer, 0);
      merged.set(chunk, buffer.length);
      buffer = merged;
      if (buffer.length < 4) return;
      const len = (buffer[2] << 8) | buffer[3];
      if (buffer.length < len) return;
      const rest = buffer.subarray(len);
      onConfirm(buffer.subarray(0, len));
      if (tls && rest.length) tls.push(rest);
    });
    socket.onError((res) => finish(new Error((res && res.errMsg) || 'RDP connection failed.')));
    socket.onClose(() => finish(new Error('The RDP server closed the connection.')));
    socket.connect({ address: endpoint.host, port: endpoint.port, timeout: 8 });
  });
}

async function call(name, args, endpoint) {
  const input = args || {};
  if (name === 'get_info') return negotiate(endpoint, input, false);
  if (name === 'check_credentials') {
    if (!input.username || !input.password) throw new Error('username and password are required.');
    return negotiate(endpoint, input, true);
  }
  throw new Error('Unknown tool "' + name + '".');
}

module.exports = { call };
