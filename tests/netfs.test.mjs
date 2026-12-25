// End-to-end tests for the Remote Network Filesystem mini program (com.iotserv.services.netfs):
// - SMB2/3 (MD4, AES-128-CMAC, NTLMv2, signing, DCE/RPC srvsvc NetShareEnumAll, file & FS ops)
// - WebDAV (RFC 4918: OPTIONS, PROPFIND listing + quota, Basic auth, GET, PUT, MKCOL, MOVE, COPY, DELETE)
// - FTP (RFC 959/3659: USER/PASS, FEAT, EPSV/PASV, MLSD, Unix/DOS LIST, RETR, STOR, MKD, RNFR/RNTO, DELE/RMD)
// - SFTP v3 over SSH2 (against real ssh2.Server with Curve25519 + AES-CTR + HMAC-SHA2)
// - NFSv3 + MOUNTv3 + Portmapper v2 (ONC-RPC/XDR: GETPORT, EXPORT, MNT, READDIRPLUS, CREATE/WRITE/READ/MKDIR/RENAME/REMOVE/FSSTAT)
// - S3 / MinIO (AWS Signature V4, ListBuckets, ListObjectsV2, PutObject, GetObject, Copy+Delete, Delete)
// - Multi-protocol discovery (mDNS, WS-Discovery, NetBIOS NBNS, ONC-RPC Portmapper) & MCP server

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { test } from 'node:test';
import vm from 'node:vm';
import ssh2 from 'ssh2';

const cache = new Map();
function load(path) {
  const href = new URL(path, import.meta.url).href;
  if (cache.has(href)) return cache.get(href);
  const module = { exports: {} };
  cache.set(href, module.exports);
  vm.runInThisContext(
    `(function (module, exports, require) {${readFileSync(new URL(href), 'utf8')}\n})`,
    { filename: href },
  )(module, module.exports, (id) => {
    if (!id.startsWith('.')) throw new Error('unexpected import ' + id);
    return load(new URL(id, href).href);
  });
  cache.set(href, module.exports);
  return module.exports;
}

const base = '../plugins/com.iotserv.services.netfs/utils/';
const bytes = load(base + 'libs/bytes/bytes.js');
const netLib = load(base + 'libs/net/index.js');
const smb = load(base + 'smb.js');
const webdav = load(base + 'webdav.js');
const ftp = load(base + 'ftp.js');
const sftp = load(base + 'sftp.js');
const nfs = load(base + 'nfs.js');
const s3 = load(base + 's3.js');
const discover = load(base + 'discover.js');
const netfs = load(base + 'netfs_client.js');

function createMockLink({ onDatagram, mdnsServices = {}, tls = false } = {}) {
  return {
    available: true,
    has(channel) {
      return ['tcp', 'datagram', 'mdns'].includes(channel);
    },
    supports(feature) {
      return feature === 'tls' ? tls : false;
    },
    tcp(host, port) {
      const listeners = { connect: [], message: [], error: [], close: [] };
      const sock = net.createConnection({ host, port });
      sock.on('connect', () => {
        for (const fn of listeners.connect) fn({});
      });
      sock.on('data', (chunk) => {
        const ab = chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength);
        for (const fn of listeners.message) fn({ message: ab });
      });
      sock.on('error', (err) => {
        for (const fn of listeners.error) fn({ errMsg: err.message, code: err.code });
      });
      sock.on('close', () => {
        for (const fn of listeners.close) fn({});
      });
      return {
        onConnect(fn) { listeners.connect.push(fn); },
        onMessage(fn) { listeners.message.push(fn); },
        onError(fn) { listeners.error.push(fn); },
        onClose(fn) { listeners.close.push(fn); },
        write(data) {
          sock.write(Buffer.from(bytes.of(data)));
        },
        close() {
          sock.end();
        },
      };
    },
    async mdns(type) {
      return mdnsServices[type] || [];
    },
    async datagram() {
      const msgListeners = [];
      return {
        port: 55000,
        onMessage(fn) { msgListeners.push(fn); },
        onClose() {},
        send(host, port, data) {
          if (!onDatagram) return;
          const replies = onDatagram(host, port, Buffer.from(bytes.of(data))) || [];
          setImmediate(() => {
            for (const r of replies) {
              const buf = Buffer.isBuffer(r.data) ? r.data : Buffer.from(r.data);
              const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
              for (const fn of msgListeners) {
                fn({ family: 4, host: r.host, port: r.port, data: ab });
              }
            }
          });
        },
        close() {},
      };
    },
  };
}

function listenServer(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

// ------------------------------------------------------------------ 1. Crypto primitives (MD4 + AES-128-CMAC)

test('SMB crypto: MD4 (RFC 1320) and AES-128-CMAC (RFC 4493) vectors', () => {
  assert.equal(bytes.toHex(smb.md4(bytes.fromText(''))), '31d6cfe0d16ae931b73c59d7e0c089c0');
  assert.equal(bytes.toHex(smb.md4(bytes.fromText('abc'))), 'a448017aaf21d8525fc10ae87aa6729d');
  assert.equal(bytes.toHex(smb.md4(bytes.fromText('message digest'))), 'd9130a8164549fe818874806e1c7014b');

  // RFC 4493 Example 1 & 2
  const key = bytes.fromHex('2b7e151628aed2a6abf7158809cf4f3c');
  assert.equal(bytes.toHex(smb.aes128Cmac(key, new Uint8Array(0))), 'bb1d6929e95937287fa37d129b756746');
  const msg16 = bytes.fromHex('6bc1bee22e409f96e93d7e117393172a');
  assert.equal(bytes.toHex(smb.aes128Cmac(key, msg16)), '070a16b46b4d4144f79bdd9dd04a287c');
});

// ------------------------------------------------------------------ 2. SMB2/3 End-to-End

function buildSmb2Frame(status, command, messageId, treeId, sessionId, body) {
  const hdr = Buffer.alloc(64);
  hdr.set([0xfe, 0x53, 0x4d, 0x42], 0);
  hdr.writeUInt16LE(64, 4);
  hdr.writeUInt16LE(1, 6);
  hdr.writeUInt32LE(status >>> 0, 8);
  hdr.writeUInt16LE(command, 12);
  hdr.writeUInt16LE(32, 14);
  hdr.writeUInt32LE(1, 16); // SMB2_FLAGS_SERVER_TO_REDIR
  hdr.writeBigUInt64LE(BigInt(messageId), 24);
  hdr.writeUInt32LE(treeId >>> 0, 36);
  Buffer.from(sessionId).copy(hdr, 40, 0, 8);
  const full = Buffer.concat([hdr, body]);
  const nb = Buffer.alloc(4);
  nb.writeUInt32BE(full.length, 0);
  return Buffer.concat([nb, full]);
}

function buildSrvsvcShareEnumResp(shares) {
  const parts = [];
  const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; };
  parts.push(u32(1)); // level
  parts.push(u32(1)); // switch
  parts.push(u32(0x00020004)); // ctr ptr
  parts.push(u32(shares.length)); // count
  parts.push(u32(0x00020008)); // arr ptr
  parts.push(u32(shares.length)); // maxCount
  for (let i = 0; i < shares.length; i++) {
    parts.push(u32(0x00020010 + i * 8)); // namePtr
    parts.push(u32(shares[i].rawType)); // type
    parts.push(u32(0x00020014 + i * 8)); // remarkPtr
  }
  const pushStr = (s) => {
    const str = s + '\0';
    const raw = Buffer.from(str, 'utf16le');
    const pad = (4 - (raw.length % 4)) % 4;
    parts.push(u32(str.length), u32(0), u32(str.length), raw, Buffer.alloc(pad));
  };
  for (const sh of shares) {
    pushStr(sh.name);
    pushStr(sh.remark || '');
  }
  parts.push(u32(shares.length), u32(0)); // total, status
  const stub = Buffer.concat(parts);
  const hdr = Buffer.alloc(24);
  hdr[0] = 5; hdr[2] = 2; hdr[3] = 3; hdr[4] = 0x10;
  hdr.writeUInt16LE(24 + stub.length, 8);
  hdr.writeUInt32LE(2, 12);
  hdr.writeUInt32LE(stub.length, 16);
  return Buffer.concat([hdr, stub]);
}

test('SMB2/3 end-to-end: negotiate, NTLMv2 auth, srvsvc share enum, dir/read/write/mkdir/rename/delete/statFs', async () => {
  const fsMap = new Map([
    ['docs', { isDir: true }],
    ['readme.txt', { isDir: false, data: Buffer.from('Hello SMB2/3!') }],
  ]);
  const openHandles = new Map();
  let nextFid = 1;
  let signedRequestsSeen = 0;

  const server = net.createServer((sock) => {
    let rx = Buffer.alloc(0);
    const sessionId = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);

    sock.on('data', (chunk) => {
      rx = Buffer.concat([rx, chunk]);
      while (rx.length >= 4) {
        const len = rx.readUInt32BE(0);
        if (rx.length < 4 + len) break;
        const msg = rx.subarray(4, 4 + len);
        rx = rx.subarray(4 + len);

        const cmd = msg.readUInt16LE(12);
        const flags = msg.readUInt32LE(16);
        const msgId = Number(msg.readBigUInt64LE(24));
        const tid = msg.readUInt32LE(36);
        const body = msg.subarray(64);
        if (flags & 0x08) signedRequestsSeen++;

        if (cmd === 0x0000) {
          // NEGOTIATE -> choose SMB 3.1.1 with signing required
          const b = Buffer.alloc(65);
          b.writeUInt16LE(65, 0);
          b.writeUInt16LE(0x0003, 2); // Signing enabled + required
          b.writeUInt16LE(0x0311, 4); // SMB 3.1.1
          b.writeUInt32LE(65536, 28);
          b.writeUInt32LE(65536, 32);
          b.writeUInt32LE(65536, 36);
          sock.write(buildSmb2Frame(0, cmd, msgId, 0, Buffer.alloc(8), b));
        } else if (cmd === 0x0001) {
          // SESSION_SETUP
          const secOff = body.readUInt16LE(12);
          const secLen = body.readUInt16LE(14);
          const sec = msg.subarray(secOff, secOff + secLen);
          const idx = sec.indexOf(Buffer.from('NTLMSSP\0'));
          const ntlmType = idx >= 0 ? sec.readUInt32LE(idx + 8) : 0;
          if (ntlmType === 1) {
            // Return NTLM Type 2 Challenge
            const targetName = Buffer.from('WORKGROUP', 'utf16le');
            const ch = Buffer.alloc(56 + targetName.length);
            ch.set(Buffer.from('NTLMSSP\0'), 0);
            ch.writeUInt32LE(2, 8);
            ch.writeUInt16LE(targetName.length, 12);
            ch.writeUInt16LE(targetName.length, 14);
            ch.writeUInt32LE(56, 16);
            ch.writeUInt32LE(0x00088201, 20);
            Buffer.from([0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88]).copy(ch, 24);
            targetName.copy(ch, 56);
            const b = Buffer.alloc(8 + ch.length);
            b.writeUInt16LE(9, 0);
            b.writeUInt16LE(64 + 8, 4);
            b.writeUInt16LE(ch.length, 6);
            ch.copy(b, 8);
            sock.write(buildSmb2Frame(0xc0000016, cmd, msgId, 0, sessionId, b));
          } else {
            const b = Buffer.alloc(9);
            b.writeUInt16LE(9, 0);
            b.writeUInt16LE(0, 2); // authenticated (not guest)
            sock.write(buildSmb2Frame(0, cmd, msgId, 0, sessionId, b));
          }
        } else if (cmd === 0x0003) {
          // TREE_CONNECT
          const pathOff = body.readUInt16LE(4);
          const pathLen = body.readUInt16LE(6);
          const unc = msg.subarray(pathOff, pathOff + pathLen).toString('utf16le');
          const assignedTid = unc.endsWith('IPC$') ? 10 : 20;
          const b = Buffer.alloc(16);
          b.writeUInt16LE(16, 0);
          b[2] = assignedTid === 10 ? 2 : 1;
          sock.write(buildSmb2Frame(0, cmd, msgId, assignedTid, sessionId, b));
        } else if (cmd === 0x0004 || cmd === 0x0002) {
          const b = Buffer.alloc(4);
          b.writeUInt16LE(4, 0);
          sock.write(buildSmb2Frame(0, cmd, msgId, tid, sessionId, b));
        } else if (cmd === 0x0005) {
          // CREATE
          const disp = body.readUInt32LE(36);
          const createOpts = body.readUInt32LE(40);
          const nameOff = body.readUInt16LE(44);
          const nameLen = body.readUInt16LE(46);
          const name = nameLen ? msg.subarray(nameOff, nameOff + nameLen).toString('utf16le').replace(/\\/g, '/') : '';
          if (tid === 20 && disp === 2 && (createOpts & 1)) {
            fsMap.set(name, { isDir: true });
          } else if (tid === 20 && disp === 5) {
            fsMap.set(name, { isDir: false, data: Buffer.alloc(0) });
          } else if (tid === 20 && name && !fsMap.has(name)) {
            const errBody = Buffer.alloc(9);
            errBody.writeUInt16LE(9, 0);
            sock.write(buildSmb2Frame(0xc0000034, cmd, msgId, tid, sessionId, errBody));
            continue;
          }
          const fid = Buffer.alloc(16);
          fid.writeUInt32LE(nextFid++, 0);
          openHandles.set(fid.toString('hex'), { tid, name, listed: false });
          const entry = fsMap.get(name);
          const b = Buffer.alloc(89);
          b.writeUInt16LE(89, 0);
          b.writeBigUInt64LE(BigInt(entry && entry.data ? entry.data.length : 0), 48);
          b.writeUInt32LE(entry && entry.isDir ? 0x10 : 0x80, 56);
          fid.copy(b, 64);
          sock.write(buildSmb2Frame(0, cmd, msgId, tid, sessionId, b));
        } else if (cmd === 0x0006) {
          const fid = body.subarray(8, 24).toString('hex');
          openHandles.delete(fid);
          const b = Buffer.alloc(60);
          b.writeUInt16LE(60, 0);
          sock.write(buildSmb2Frame(0, cmd, msgId, tid, sessionId, b));
        } else if (cmd === 0x000b) {
          // IOCTL (FSCTL_PIPE_TRANSCEIVE)
          const inOff = body.readUInt32LE(24);
          const inLen = body.readUInt32LE(28);
          const pdu = msg.subarray(inOff, inOff + inLen);
          const ptype = pdu[2];
          let outPdu;
          if (ptype === 11) {
            // BindAck
            outPdu = Buffer.alloc(32);
            outPdu[0] = 5; outPdu[2] = 12; outPdu[3] = 3;
            outPdu.writeUInt16LE(32, 8);
          } else {
            outPdu = buildSrvsvcShareEnumResp([
              { name: 'Public', rawType: 0, remark: 'Public Files' },
              { name: 'Media', rawType: 0, remark: 'Movies' },
              { name: 'IPC$', rawType: 0x80000003, remark: 'IPC' },
            ]);
          }
          const b = Buffer.alloc(48 + outPdu.length);
          b.writeUInt16LE(49, 0);
          b.writeUInt32LE(64 + 48, 32);
          b.writeUInt32LE(outPdu.length, 36);
          outPdu.copy(b, 48);
          sock.write(buildSmb2Frame(0, cmd, msgId, tid, sessionId, b));
        } else if (cmd === 0x000e) {
          // QUERY_DIRECTORY
          const fid = body.subarray(8, 24).toString('hex');
          const h = openHandles.get(fid);
          if (!h || h.listed) {
            const eb = Buffer.alloc(9);
            eb.writeUInt16LE(9, 0);
            sock.write(buildSmb2Frame(0x80000006, cmd, msgId, tid, sessionId, eb));
            continue;
          }
          h.listed = true;
          const items = [];
          for (const [k, v] of fsMap.entries()) {
            const prefix = h.name ? h.name + '/' : '';
            if (prefix && !k.startsWith(prefix)) continue;
            const rel = k.slice(prefix.length);
            if (!rel || rel.includes('/')) continue;
            items.push({ name: rel, isDir: v.isDir, size: v.data ? v.data.length : 0 });
          }
          const recs = items.map((it, idx) => {
            const nameBuf = Buffer.from(it.name, 'utf16le');
            const recLen = Math.ceil((104 + nameBuf.length) / 8) * 8;
            const rec = Buffer.alloc(recLen);
            rec.writeUInt32LE(idx < items.length - 1 ? recLen : 0, 0);
            rec.writeBigUInt64LE(BigInt(it.size), 40);
            rec.writeUInt32LE(it.isDir ? 0x10 : 0x80, 56);
            rec.writeUInt32LE(nameBuf.length, 60);
            nameBuf.copy(rec, 104);
            return rec;
          });
          const data = Buffer.concat(recs);
          const b = Buffer.alloc(8 + data.length);
          b.writeUInt16LE(9, 0);
          b.writeUInt16LE(64 + 8, 2);
          b.writeUInt32LE(data.length, 4);
          data.copy(b, 8);
          sock.write(buildSmb2Frame(0, cmd, msgId, tid, sessionId, b));
        } else if (cmd === 0x0010) {
          // QUERY_INFO (FileFsFullSizeInformation)
          const info = Buffer.alloc(32);
          info.writeBigUInt64LE(1000000n, 0); // total units
          info.writeBigUInt64LE(400000n, 8);  // caller avail units
          info.writeBigUInt64LE(400000n, 16);
          info.writeUInt32LE(8, 24);         // sectorsPerUnit
          info.writeUInt32LE(512, 28);       // bytesPerSector -> 4096 bytes/unit
          const b = Buffer.alloc(8 + info.length);
          b.writeUInt16LE(9, 0);
          b.writeUInt16LE(64 + 8, 2);
          b.writeUInt32LE(info.length, 4);
          info.copy(b, 8);
          sock.write(buildSmb2Frame(0, cmd, msgId, tid, sessionId, b));
        } else if (cmd === 0x0008) {
          // READ
          const readLen = body.readUInt32LE(4);
          const readOff = Number(body.readBigUInt64LE(8));
          const fid = body.subarray(16, 32).toString('hex');
          const h = openHandles.get(fid);
          const data = (h && fsMap.get(h.name)?.data) || Buffer.alloc(0);
          const slice = data.subarray(readOff, readOff + readLen);
          const b = Buffer.alloc(16 + slice.length);
          b.writeUInt16LE(17, 0);
          b[2] = 64 + 16;
          b.writeUInt32LE(slice.length, 4);
          slice.copy(b, 16);
          sock.write(buildSmb2Frame(0, cmd, msgId, tid, sessionId, b));
        } else if (cmd === 0x0009) {
          // WRITE
          const dataOff = body.readUInt16LE(2);
          const writeLen = body.readUInt32LE(4);
          const writeOff = Number(body.readBigUInt64LE(8));
          const fid = body.subarray(16, 32).toString('hex');
          const h = openHandles.get(fid);
          const slice = msg.subarray(dataOff, dataOff + writeLen);
          if (h) {
            const cur = fsMap.get(h.name)?.data || Buffer.alloc(0);
            const next = Buffer.alloc(Math.max(cur.length, writeOff + slice.length));
            cur.copy(next, 0);
            slice.copy(next, writeOff);
            fsMap.set(h.name, { isDir: false, data: next });
          }
          const b = Buffer.alloc(17);
          b.writeUInt16LE(17, 0);
          b.writeUInt32LE(writeLen, 4);
          sock.write(buildSmb2Frame(0, cmd, msgId, tid, sessionId, b));
        } else if (cmd === 0x0011) {
          // SET_INFO (Rename 0x0A or Delete 0x0D)
          const infoClass = body[3];
          const bufLen = body.readUInt32LE(4);
          const bufOff = body.readUInt16LE(8);
          const fid = body.subarray(16, 32).toString('hex');
          const h = openHandles.get(fid);
          const infoBuf = msg.subarray(bufOff, bufOff + bufLen);
          if (h && infoClass === 0x0a) {
            const dstLen = infoBuf.readUInt32LE(16);
            const dstName = infoBuf.subarray(20, 20 + dstLen).toString('utf16le').replace(/\\/g, '/');
            const val = fsMap.get(h.name);
            fsMap.delete(h.name);
            fsMap.set(dstName, val);
          } else if (h && infoClass === 0x0d && infoBuf[0] === 1) {
            fsMap.delete(h.name);
          }
          const b = Buffer.alloc(2);
          b.writeUInt16LE(2, 0);
          sock.write(buildSmb2Frame(0, cmd, msgId, tid, sessionId, b));
        }
      }
    });
  });

  const port = await listenServer(server);
  const link = createMockLink();
  const netClient = netLib.create(link, { route: 'link' });
  const session = new netfs.NetFsSession(netClient, {
    host: '127.0.0.1',
    port,
    protocol: 'smb',
    username: 'alice',
    password: 'secret',
  });

  try {
    const info = await session.connect();
    assert.equal(info.protocol, 'smb');
    assert.equal(info.share, 'Public');
    assert.deepEqual(info.shares.map((s) => s.name), ['Public', 'Media']);
    assert.equal(info.capacity.total, 1000000 * 4096);
    assert.equal(info.capacity.free, 400000 * 4096);
    assert.ok(signedRequestsSeen > 0, 'SMB3 requests must be signed when server requires signing');

    const entries = await session.listDir('/');
    assert.deepEqual(entries.map((e) => e.name), ['docs', 'readme.txt']);

    assert.equal(await session.readText('/readme.txt'), 'Hello SMB2/3!');

    await session.writeText('/note.txt', 'Uploaded via SMB3');
    assert.equal(await session.readText('/note.txt'), 'Uploaded via SMB3');

    await session.mkdir('/newdir');
    await session.rename('/note.txt', '/renamed.txt');
    assert.equal(await session.readText('/renamed.txt'), 'Uploaded via SMB3');

    await session.remove('/renamed.txt', false);
    const after = await session.listDir('/');
    assert.ok(!after.some((e) => e.name === 'renamed.txt'));
    assert.ok(after.some((e) => e.name === 'newdir' && e.isDir));
  } finally {
    session.close();
    netClient.close();
    await closeServer(server);
  }
});

// ------------------------------------------------------------------ 3. WebDAV End-to-End

test('WebDAV end-to-end: OPTIONS, PROPFIND listing + quota, Basic auth, GET, PUT, MKCOL, MOVE, COPY, DELETE', async () => {
  const files = new Map([
    ['/dav', { isDir: true }],
    ['/dav/photos', { isDir: true }],
    ['/dav/hello.txt', { isDir: false, data: Buffer.from('WebDAV content'), mtime: 'Sun, 20 Dec 2026 10:00:00 GMT' }],
  ]);

  const expectedAuth = 'Basic ' + Buffer.from('admin:davpass').toString('base64');

  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== expectedAuth) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="WebDAV"' });
      res.end();
      return;
    }
    const urlPath = decodeURIComponent(req.url.replace(/\/+$/, '')) || '/';
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      if (req.method === 'OPTIONS') {
        res.writeHead(200, { DAV: '1, 2', Allow: 'OPTIONS, PROPFIND, GET, PUT, MKCOL, MOVE, COPY, DELETE', Server: 'OpenIoTHub-DAV/1.0' });
        res.end();
        return;
      }
      if (req.method === 'PROPFIND') {
        const depth = req.headers.depth || '1';
        if (depth === '0') {
          res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
          res.end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>${urlPath}/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype><d:quota-available-bytes>500000</d:quota-available-bytes><d:quota-used-bytes>100000</d:quota-used-bytes></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`);
          return;
        }
        const responses = [`<d:response><d:href>${urlPath}/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`];
        const prefix = urlPath === '/' ? '/' : urlPath + '/';
        for (const [k, v] of files.entries()) {
          if (k === urlPath || !k.startsWith(prefix)) continue;
          const rest = k.slice(prefix.length);
          if (rest.includes('/')) continue;
          responses.push(
            `<d:response><d:href>${encodeURI(k)}${v.isDir ? '/' : ''}</d:href><d:propstat><d:prop>` +
            `<d:displayname>${rest}</d:displayname>` +
            `<d:resourcetype>${v.isDir ? '<d:collection/>' : ''}</d:resourcetype>` +
            `<d:getcontentlength>${v.data ? v.data.length : 0}</d:getcontentlength>` +
            `<d:getlastmodified>${v.mtime || 'Sun, 20 Dec 2026 10:00:00 GMT'}</d:getlastmodified>` +
            `</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
          );
        }
        res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
        res.end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${responses.join('')}</d:multistatus>`);
        return;
      }
      if (req.method === 'GET') {
        const item = files.get(urlPath);
        if (!item || item.isDir) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(item.data);
        return;
      }
      if (req.method === 'PUT') {
        files.set(urlPath, { isDir: false, data: body });
        res.writeHead(201);
        res.end();
        return;
      }
      if (req.method === 'MKCOL') {
        files.set(urlPath, { isDir: true });
        res.writeHead(201);
        res.end();
        return;
      }
      if (req.method === 'MOVE' || req.method === 'COPY') {
        const dest = new URL(req.headers.destination).pathname.replace(/\/+$/, '');
        const item = files.get(urlPath);
        if (!item) { res.writeHead(404); res.end(); return; }
        files.set(dest, { isDir: item.isDir, data: item.data ? Buffer.from(item.data) : undefined });
        if (req.method === 'MOVE') files.delete(urlPath);
        res.writeHead(201);
        res.end();
        return;
      }
      if (req.method === 'DELETE') {
        files.delete(urlPath);
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(405);
      res.end();
    });
  });

  const port = await listenServer(server);
  const link = createMockLink();
  const netClient = netLib.create(link, { route: 'link' });
  const session = new netfs.NetFsSession(netClient, {
    host: '127.0.0.1',
    port,
    protocol: 'webdav',
    path: '/dav',
    username: 'admin',
    password: 'davpass',
  });

  try {
    const info = await session.connect();
    assert.equal(info.protocol, 'webdav');
    assert.equal(info.capacity.total, 600000);
    assert.equal(info.capacity.free, 500000);

    const list = await session.listDir('/');
    assert.deepEqual(list.map((e) => e.name), ['photos', 'hello.txt']);

    assert.equal(await session.readText('/hello.txt'), 'WebDAV content');
    await session.writeText('/new.txt', 'Created on WebDAV');
    assert.equal(await session.readText('/new.txt'), 'Created on WebDAV');

    await session.mkdir('/archive');
    await session.rename('/new.txt', '/moved.txt');
    assert.equal(await session.readText('/moved.txt'), 'Created on WebDAV');

    await session.remove('/moved.txt', false);
    const list2 = await session.listDir('/');
    assert.ok(list2.some((e) => e.name === 'archive' && e.isDir));
    assert.ok(!list2.some((e) => e.name === 'moved.txt'));
  } finally {
    session.close();
    netClient.close();
    await closeServer(server);
  }
});

// ------------------------------------------------------------------ 4. FTP End-to-End

test('FTP end-to-end: login, FEAT, EPSV, MLSD, LIST parsers, RETR, STOR, MKD, RNFR/RNTO, DELE, RMD', async () => {
  // Unit-check Unix & DOS LIST parsers
  const unixList = ftp.parseList(
    'drwxr-xr-x 2 root root 4096 Dec 20 12:00 docs\r\n-rw-r--r-- 1 root root 1234 Dec 20 12:05 report.pdf\r\n',
    '/',
  );
  assert.equal(unixList.length, 2);
  assert.equal(unixList[0].isDir, true);
  assert.equal(unixList[1].size, 1234);

  const dosList = ftp.parseList(
    '12-20-26  02:30PM       <DIR>          Share\r\n12-20-26  02:31PM                  512 readme.txt\r\n',
    '/',
  );
  assert.equal(dosList.length, 2);
  assert.equal(dosList[0].name, 'Share');
  assert.equal(dosList[1].size, 512);

  const store = new Map([
    ['/folder', { isDir: true }],
    ['/welcome.txt', { isDir: false, data: Buffer.from('FTP Hello World') }],
  ]);

  const server = net.createServer((ctrl) => {
    let dataServer = null;
    let pendingDataConn = null;
    let dataWaiter = null;
    let rnfr = '';

    const getDataConn = () =>
      new Promise((resolve) => {
        if (pendingDataConn) {
          const c = pendingDataConn;
          pendingDataConn = null;
          resolve(c);
        } else {
          dataWaiter = resolve;
        }
      });

    ctrl.write('220 OpenIoTHub Mock FTP Ready\r\n');
    let buf = '';
    ctrl.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        const sp = line.indexOf(' ');
        const cmd = (sp >= 0 ? line.slice(0, sp) : line).toUpperCase();
        const arg = sp >= 0 ? line.slice(sp + 1).trim() : '';

        if (cmd === 'USER') ctrl.write('331 Password required\r\n');
        else if (cmd === 'PASS') ctrl.write('230 Logged in\r\n');
        else if (cmd === 'FEAT') ctrl.write('211-Features:\r\n UTF8\r\n MLSD\r\n211 End\r\n');
        else if (cmd === 'OPTS') ctrl.write('200 UTF8 set\r\n');
        else if (cmd === 'TYPE') ctrl.write('200 Type set\r\n');
        else if (cmd === 'SYST') ctrl.write('215 UNIX Type: L8\r\n');
        else if (cmd === 'EPSV') {
          if (dataServer) dataServer.close();
          pendingDataConn = null;
          dataServer = net.createServer((ds) => {
            if (dataWaiter) {
              const w = dataWaiter;
              dataWaiter = null;
              w(ds);
            } else {
              pendingDataConn = ds;
            }
          });
          dataServer.listen(0, '127.0.0.1', () => {
            ctrl.write(`229 Entering Extended Passive Mode (|||${dataServer.address().port}|)\r\n`);
          });
        } else if (cmd === 'MLSD') {
          const dir = arg || '/';
          ctrl.write('150 Opening MLSD data connection\r\n');
          getDataConn().then((ds) => {
            const prefix = dir === '/' ? '/' : dir + '/';
            let out = '';
            for (const [k, v] of store.entries()) {
              if (k === dir || !k.startsWith(prefix)) continue;
              const name = k.slice(prefix.length);
              if (name.includes('/')) continue;
              out += `type=${v.isDir ? 'dir' : 'file'};size=${v.data ? v.data.length : 0};modify=20261220120000; ${name}\r\n`;
            }
            ds.end(out, () => ctrl.write('226 Transfer complete\r\n'));
          });
        } else if (cmd === 'RETR') {
          const item = store.get(arg);
          if (!item || item.isDir) { ctrl.write('550 Not found\r\n'); continue; }
          ctrl.write('150 Opening binary data connection\r\n');
          getDataConn().then((ds) => {
            ds.end(item.data, () => ctrl.write('226 Transfer complete\r\n'));
          });
        } else if (cmd === 'STOR') {
          ctrl.write('150 Ready for upload\r\n');
          getDataConn().then((ds) => {
            const parts = [];
            ds.on('data', (c) => parts.push(c));
            ds.on('end', () => {
              store.set(arg, { isDir: false, data: Buffer.concat(parts) });
              ctrl.write('226 Upload complete\r\n');
            });
          });
        } else if (cmd === 'MKD') {
          store.set(arg, { isDir: true });
          ctrl.write(`257 "${arg}" created\r\n`);
        } else if (cmd === 'RNFR') {
          rnfr = arg;
          ctrl.write('350 Ready for RNTO\r\n');
        } else if (cmd === 'RNTO') {
          const val = store.get(rnfr);
          store.delete(rnfr);
          store.set(arg, val);
          ctrl.write('250 Renamed\r\n');
        } else if (cmd === 'DELE' || cmd === 'RMD') {
          store.delete(arg);
          ctrl.write('250 Deleted\r\n');
        } else if (cmd === 'QUIT') {
          ctrl.write('221 Bye\r\n');
          if (dataServer) dataServer.close();
          ctrl.end();
        }
      }
    });
    ctrl.on('close', () => {
      if (dataServer) dataServer.close();
    });
  });

  const port = await listenServer(server);
  const link = createMockLink();
  const netClient = netLib.create(link, { route: 'link' });
  const session = new netfs.NetFsSession(netClient, {
    host: '127.0.0.1',
    port,
    protocol: 'ftp',
    username: 'ftpuser',
    password: 'ftppass',
  });

  try {
    const info = await session.connect();
    assert.equal(info.protocol, 'ftp');
    const entries = await session.listDir('/');
    assert.deepEqual(entries.map((e) => e.name), ['folder', 'welcome.txt']);
    assert.equal(await session.readText('/welcome.txt'), 'FTP Hello World');

    await session.writeText('/up.txt', 'Uploaded via FTP');
    assert.equal(await session.readText('/up.txt'), 'Uploaded via FTP');
    await session.mkdir('/sub');
    await session.rename('/up.txt', '/up2.txt');
    assert.equal(await session.readText('/up2.txt'), 'Uploaded via FTP');
    await session.remove('/up2.txt', false);
    await session.remove('/sub', true);
    const after = await session.listDir('/');
    assert.deepEqual(after.map((e) => e.name), ['folder', 'welcome.txt']);
  } finally {
    session.close();
    netClient.close();
    await closeServer(server);
  }
});

// ------------------------------------------------------------------ 5. SFTP v3 over real SSH2 Server

test('SFTP v3 end-to-end against real ssh2.Server (Curve25519 + AES-CTR + HMAC-SHA2)', async () => {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const hostKeyPem = privateKey.export({ type: 'pkcs1', format: 'pem' });

  const fsMap = new Map([
    ['/home/alice', { isDir: true }],
    ['/home/alice/hello.txt', { isDir: false, data: Buffer.from('SFTP real SSH2!') }],
  ]);

  const sshServer = new ssh2.Server({ hostKeys: [hostKeyPem] }, (client) => {
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === 'alice' && ctx.password === 'sshpass') {
        ctx.accept();
      } else {
        ctx.reject(['password']);
      }
    });
    client.on('ready', () => {
      client.on('session', (accept) => {
        const sess = accept();
        sess.on('sftp', (acceptSftp) => {
          const s = acceptSftp();
          const handles = new Map();
          let hid = 1;
          const mkHandle = (obj) => {
            const b = Buffer.alloc(4);
            b.writeUInt32BE(hid++, 0);
            handles.set(b.toString('hex'), obj);
            return b;
          };

          s.on('REALPATH', (reqid, p) => {
            const target = p === '.' ? '/home/alice' : p;
            s.name(reqid, [{ filename: target, longname: target, attrs: { mode: 0o040755 } }]);
          });
          s.on('OPENDIR', (reqid, p) => {
            s.handle(reqid, mkHandle({ dir: p, done: false }));
          });
          s.on('READDIR', (reqid, handle) => {
            const h = handles.get(handle.toString('hex'));
            if (!h || h.done) { s.status(reqid, 1); return; }
            h.done = true;
            const prefix = h.dir === '/' ? '/' : h.dir + '/';
            const list = [];
            for (const [k, v] of fsMap.entries()) {
              if (k === h.dir || !k.startsWith(prefix)) continue;
              const name = k.slice(prefix.length);
              if (name.includes('/')) continue;
              list.push({
                filename: name,
                longname: (v.isDir ? 'd' : '-') + 'rw-r--r-- 1 alice alice ' + (v.data ? v.data.length : 0) + ' Dec 20 12:00 ' + name,
                attrs: {
                  mode: v.isDir ? 0o040755 : 0o100644,
                  size: v.data ? v.data.length : 0,
                  mtime: 1766200000,
                  atime: 1766200000,
                },
              });
            }
            s.name(reqid, list);
          });
          s.on('OPEN', (reqid, filename, flags) => {
            const isWrite = (flags & 2) !== 0;
            if (isWrite) fsMap.set(filename, { isDir: false, data: Buffer.alloc(0) });
            else if (!fsMap.has(filename)) { s.status(reqid, 2); return; }
            s.handle(reqid, mkHandle({ file: filename }));
          });
          s.on('READ', (reqid, handle, offset, length) => {
            const h = handles.get(handle.toString('hex'));
            const item = h && fsMap.get(h.file);
            if (!item || offset >= item.data.length) { s.status(reqid, 1); return; }
            s.data(reqid, item.data.subarray(offset, offset + length));
          });
          s.on('WRITE', (reqid, handle, offset, data) => {
            const h = handles.get(handle.toString('hex'));
            if (h) {
              const cur = fsMap.get(h.file)?.data || Buffer.alloc(0);
              const next = Buffer.alloc(Math.max(cur.length, offset + data.length));
              cur.copy(next, 0);
              data.copy(next, offset);
              fsMap.set(h.file, { isDir: false, data: next });
            }
            s.status(reqid, 0);
          });
          s.on('CLOSE', (reqid, handle) => {
            handles.delete(handle.toString('hex'));
            s.status(reqid, 0);
          });
          s.on('MKDIR', (reqid, p) => {
            fsMap.set(p, { isDir: true });
            s.status(reqid, 0);
          });
          s.on('RENAME', (reqid, oldP, newP) => {
            const v = fsMap.get(oldP);
            fsMap.delete(oldP);
            fsMap.set(newP, v);
            s.status(reqid, 0);
          });
          s.on('REMOVE', (reqid, p) => {
            fsMap.delete(p);
            s.status(reqid, 0);
          });
          s.on('RMDIR', (reqid, p) => {
            fsMap.delete(p);
            s.status(reqid, 0);
          });
        });
      });
    });
  });

  const port = await listenServer(sshServer);
  const link = createMockLink();
  const netClient = netLib.create(link, { route: 'link' });
  const session = new netfs.NetFsSession(netClient, {
    host: '127.0.0.1',
    port,
    protocol: 'sftp',
    username: 'alice',
    password: 'sshpass',
  });

  try {
    const info = await session.connect();
    assert.equal(info.protocol, 'sftp');
    assert.equal(info.homePath, '/home/alice');

    const entries = await session.listDir('/home/alice');
    assert.deepEqual(entries.map((e) => e.name), ['hello.txt']);
    assert.equal(await session.readText('/home/alice/hello.txt'), 'SFTP real SSH2!');

    await session.writeText('/home/alice/new.txt', 'Written over Curve25519 SFTP');
    assert.equal(await session.readText('/home/alice/new.txt'), 'Written over Curve25519 SFTP');

    await session.mkdir('/home/alice/sub');
    await session.rename('/home/alice/new.txt', '/home/alice/moved.txt');
    assert.equal(await session.readText('/home/alice/moved.txt'), 'Written over Curve25519 SFTP');
    await session.remove('/home/alice/moved.txt', false);
    await session.remove('/home/alice/sub', true);
  } finally {
    session.close();
    netClient.close();
    await closeServer(sshServer);
  }
});

// ------------------------------------------------------------------ 6. NFSv3 + MOUNTv3 + Portmapper v2 End-to-End

function xU32(v) { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0, 0); return b; }
function xU64(v) { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(v), 0); return b; }
function xOpaque(d) {
  const raw = Buffer.isBuffer(d) ? d : Buffer.from(String(d), 'utf8');
  const pad = (4 - (raw.length % 4)) % 4;
  return Buffer.concat([xU32(raw.length), raw, Buffer.alloc(pad)]);
}
function xFattr3(isDir, size) {
  return Buffer.concat([
    xU32(isDir ? 2 : 1), xU32(isDir ? 0o755 : 0o644), xU32(1), xU32(0), xU32(0),
    xU64(size), xU64(size), xU32(0), xU32(0), xU64(1), xU64(1),
    xU32(0), xU32(0), xU32(1766200000), xU32(0), xU32(1766200000), xU32(0),
  ]);
}
function rpcReplyFrame(xid, body) {
  const msg = Buffer.concat([xU32(xid), xU32(1), xU32(0), xU32(0), xU32(0), xU32(0), body]);
  return Buffer.concat([xU32((0x80000000 | msg.length) >>> 0), msg]);
}

test('NFSv3 + MOUNTv3 + Portmapper v2 end-to-end', async () => {
  const nodes = new Map([
    ['/', { isDir: true }],
    ['/docs', { isDir: true }],
    ['/info.txt', { isDir: false, data: Buffer.from('NFSv3 Open Protocol!') }],
  ]);

  const rpcServer = net.createServer((sock) => {
    let rx = Buffer.alloc(0);
    sock.on('data', (c) => {
      rx = Buffer.concat([rx, c]);
      if (rx.length < 4) return;
      const len = rx.readUInt32BE(0) & 0x7fffffff;
      if (rx.length < 4 + len) return;
      const msg = rx.subarray(4, 4 + len);
      rx = rx.subarray(4 + len);

      const xid = msg.readUInt32BE(0);
      const prog = msg.readUInt32BE(12);
      const proc = msg.readUInt32BE(20);
      // Skip cred & verf
      let off = 24;
      off += 4; const cLen = msg.readUInt32BE(off); off += 4 + cLen + ((4 - (cLen % 4)) % 4);
      off += 4; const vLen = msg.readUInt32BE(off); off += 4 + vLen + ((4 - (vLen % 4)) % 4);
      const args = msg.subarray(off);
      let aOff = 0;
      const rdU32 = () => { const v = args.readUInt32BE(aOff); aOff += 4; return v; };
      const rdU64 = () => { const v = Number(args.readBigUInt64BE(aOff)); aOff += 8; return v; };
      const rdOpaque = () => {
        const l = rdU32();
        const out = args.subarray(aOff, aOff + l);
        aOff += l + ((4 - (l % 4)) % 4);
        return out;
      };
      const rdStr = () => rdOpaque().toString('utf8');

      if (prog === 100000 && proc === 3) {
        // PMAPPROC_GETPORT -> return our own server port
        sock.end(rpcReplyFrame(xid, xU32(rpcServer.address().port)));
      } else if (prog === 100005 && proc === 5) {
        // MOUNT EXPORT
        sock.end(rpcReplyFrame(xid, Buffer.concat([xU32(1), xOpaque('/export/data'), xU32(1), xOpaque('*'), xU32(0), xU32(0)])));
      } else if (prog === 100005 && proc === 1) {
        // MOUNT MNT
        sock.end(rpcReplyFrame(xid, Buffer.concat([xU32(0), xOpaque('/'), xU32(1), xU32(1)])));
      } else if (prog === 100005 && proc === 3) {
        sock.end(rpcReplyFrame(xid, Buffer.alloc(0)));
      } else if (prog === 100003) {
        if (proc === 18) {
          // FSSTAT
          sock.end(rpcReplyFrame(xid, Buffer.concat([
            xU32(0), xU32(0), xU64(10000000), xU64(4000000), xU64(4000000),
            xU64(1000), xU64(500), xU64(500), xU32(0),
          ])));
        } else if (proc === 3) {
          // LOOKUP
          const dir = rdStr();
          const name = rdStr();
          const full = dir === '/' ? '/' + name : dir + '/' + name;
          const node = nodes.get(full);
          if (!node) { sock.end(rpcReplyFrame(xid, xU32(2))); return; }
          sock.end(rpcReplyFrame(xid, Buffer.concat([xU32(0), xOpaque(full), xU32(1), xFattr3(node.isDir, node.data ? node.data.length : 0)])));
        } else if (proc === 17) {
          // READDIRPLUS
          const dir = rdStr();
          const prefix = dir === '/' ? '/' : dir + '/';
          const parts = [xU32(0), xU32(0), Buffer.alloc(8)];
          let idx = 1;
          for (const [k, v] of nodes.entries()) {
            if (k === dir || !k.startsWith(prefix)) continue;
            const name = k.slice(prefix.length);
            if (name.includes('/')) continue;
            parts.push(
              xU32(1), xU64(idx), xOpaque(name), xU64(idx),
              xU32(1), xFattr3(v.isDir, v.data ? v.data.length : 0),
              xU32(1), xOpaque(k)
            );
            idx++;
          }
          parts.push(xU32(0), xU32(1)); // value_follows=0, eof=1
          sock.end(rpcReplyFrame(xid, Buffer.concat(parts)));
        } else if (proc === 6) {
          // READ
          const p = rdStr();
          const rOff = rdU64();
          const cnt = rdU32();
          const data = nodes.get(p)?.data || Buffer.alloc(0);
          const slice = data.subarray(rOff, rOff + cnt);
          const eof = rOff + slice.length >= data.length ? 1 : 0;
          sock.end(rpcReplyFrame(xid, Buffer.concat([xU32(0), xU32(0), xU32(slice.length), xU32(eof), xOpaque(slice)])));
        } else if (proc === 8) {
          // CREATE
          const dir = rdStr();
          const name = rdStr();
          const full = dir === '/' ? '/' + name : dir + '/' + name;
          nodes.set(full, { isDir: false, data: Buffer.alloc(0) });
          sock.end(rpcReplyFrame(xid, Buffer.concat([xU32(0), xU32(1), xOpaque(full), xU32(0)])));
        } else if (proc === 7) {
          // WRITE
          const p = rdStr();
          const wOff = rdU64();
          rdU32(); rdU32(); // count, stable
          const slice = rdOpaque();
          const cur = nodes.get(p)?.data || Buffer.alloc(0);
          const next = Buffer.alloc(Math.max(cur.length, wOff + slice.length));
          cur.copy(next, 0);
          slice.copy(next, wOff);
          nodes.set(p, { isDir: false, data: next });
          sock.end(rpcReplyFrame(xid, Buffer.concat([xU32(0), xU32(0), xU32(0), xU32(slice.length), xU32(2), Buffer.alloc(8)])));
        } else if (proc === 9) {
          // MKDIR
          const dir = rdStr();
          const name = rdStr();
          const full = dir === '/' ? '/' + name : dir + '/' + name;
          nodes.set(full, { isDir: true });
          sock.end(rpcReplyFrame(xid, Buffer.concat([xU32(0), xU32(1), xOpaque(full), xU32(0)])));
        } else if (proc === 14) {
          // RENAME
          const fromDir = rdStr();
          const fromName = rdStr();
          const toDir = rdStr();
          const toName = rdStr();
          const src = fromDir === '/' ? '/' + fromName : fromDir + '/' + fromName;
          const dst = toDir === '/' ? '/' + toName : toDir + '/' + toName;
          const val = nodes.get(src);
          nodes.delete(src);
          nodes.set(dst, val);
          sock.end(rpcReplyFrame(xid, xU32(0)));
        } else if (proc === 12 || proc === 13) {
          // REMOVE / RMDIR
          const dir = rdStr();
          const name = rdStr();
          const full = dir === '/' ? '/' + name : dir + '/' + name;
          nodes.delete(full);
          sock.end(rpcReplyFrame(xid, xU32(0)));
        }
      }
    });
  });

  const port = await listenServer(rpcServer);
  const link = createMockLink();
  const netClient = netLib.create(link, { route: 'link' });
  const client = new nfs.NfsClient(netClient, {
    host: '127.0.0.1',
    port,
    portmapPort: port,
    mountPort: port,
  });

  try {
    const info = await client.connect();
    assert.equal(info.exportPath, '/export/data');
    assert.equal(info.exports.length, 1);

    const cap = await client.statFs();
    assert.equal(cap.total, 10000000);
    assert.equal(cap.free, 4000000);

    const list = await client.listDir('/');
    assert.deepEqual(list.map((e) => e.name).sort(), ['docs', 'info.txt']);
    assert.equal(bytes.decodeText(await client.readFile('/info.txt')), 'NFSv3 Open Protocol!');

    await client.writeFile('/test.txt', 'NFSv3 write works');
    assert.equal(bytes.decodeText(await client.readFile('/test.txt')), 'NFSv3 write works');
    await client.mkdir('/created');
    await client.rename('/test.txt', '/test2.txt');
    assert.equal(bytes.decodeText(await client.readFile('/test2.txt')), 'NFSv3 write works');
    await client.remove('/test2.txt', false);
    await client.remove('/created', true);
  } finally {
    client.close();
    netClient.close();
    await closeServer(rpcServer);
  }
});

// ------------------------------------------------------------------ 7. S3 / MinIO End-to-End

test('S3 / MinIO end-to-end: AWS SigV4, ListBuckets, ListObjectsV2, Put/Get/Copy/Delete', async () => {
  const objects = new Map([
    ['media/docs/guide.txt', Buffer.from('S3 Guide')],
    ['media/hello.txt', Buffer.from('Hello MinIO')],
  ]);
  let sawSigV4 = false;

  const server = http.createServer((req, res) => {
    const auth = req.headers.authorization || '';
    if (auth.startsWith('AWS4-HMAC-SHA256 Credential=minioadmin/') && req.headers['x-amz-date'] && req.headers['x-amz-content-sha256']) {
      sawSigV4 = true;
    } else {
      res.writeHead(403);
      res.end('<Error><Message>Missing SigV4</Message></Error>');
      return;
    }

    const u = new URL(req.url, 'http://127.0.0.1');
    const keyPath = decodeURIComponent(u.pathname).replace(/^\/+/, '');
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      if (req.method === 'GET' && keyPath === '') {
        res.writeHead(200, { 'Content-Type': 'application/xml' });
        res.end('<ListAllMyBucketsResult><Buckets><Bucket><Name>media</Name><CreationDate>2026-12-20T00:00:00Z</CreationDate></Bucket></Buckets></ListAllMyBucketsResult>');
        return;
      }
      if (req.method === 'GET' && u.searchParams.get('list-type') === '2') {
        const bucket = keyPath;
        const prefix = u.searchParams.get('prefix') || '';
        const dirs = new Set();
        const contents = [];
        for (const [full, val] of objects.entries()) {
          if (!full.startsWith(bucket + '/')) continue;
          const k = full.slice(bucket.length + 1);
          if (!k.startsWith(prefix)) continue;
          const rest = k.slice(prefix.length);
          const slash = rest.indexOf('/');
          if (slash >= 0) {
            dirs.add(prefix + rest.slice(0, slash + 1));
          } else if (rest) {
            contents.push(`<Contents><Key>${k}</Key><Size>${val.length}</Size><LastModified>2026-12-20T12:00:00Z</LastModified></Contents>`);
          }
        }
        const prefixes = [...dirs].map((p) => `<CommonPrefixes><Prefix>${p}</Prefix></CommonPrefixes>`).join('');
        res.writeHead(200, { 'Content-Type': 'application/xml' });
        res.end(`<ListBucketResult>${prefixes}${contents.join('')}</ListBucketResult>`);
        return;
      }
      if (req.method === 'GET') {
        const val = objects.get(keyPath);
        if (!val) { res.writeHead(404); res.end(); return; }
        res.writeHead(200);
        res.end(val);
        return;
      }
      if (req.method === 'PUT') {
        const copySrc = req.headers['x-amz-copy-source'];
        if (copySrc) {
          const srcKey = decodeURIComponent(copySrc).replace(/^\/+/, '');
          objects.set(keyPath, Buffer.from(objects.get(srcKey) || Buffer.alloc(0)));
        } else {
          objects.set(keyPath, body);
        }
        res.writeHead(200);
        res.end();
        return;
      }
      if (req.method === 'DELETE') {
        objects.delete(keyPath);
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(405);
      res.end();
    });
  });

  const port = await listenServer(server);
  const link = createMockLink();
  const netClient = netLib.create(link, { route: 'link' });
  const session = new netfs.NetFsSession(netClient, {
    host: '127.0.0.1',
    port,
    protocol: 's3',
    username: 'minioadmin',
    password: 'miniosecret',
  });

  try {
    const info = await session.connect();
    assert.equal(info.protocol, 's3');
    assert.equal(info.share, 'media');
    assert.ok(sawSigV4);

    const root = await session.listDir('/');
    assert.deepEqual(root.map((e) => e.name), ['docs', 'hello.txt']);
    assert.equal(await session.readText('/hello.txt'), 'Hello MinIO');

    await session.writeText('/note.txt', 'Uploaded to S3');
    await session.rename('/note.txt', '/note2.txt');
    assert.equal(await session.readText('/note2.txt'), 'Uploaded to S3');
    await session.remove('/note2.txt', false);
  } finally {
    session.close();
    netClient.close();
    await closeServer(server);
  }
});

// ------------------------------------------------------------------ 8. Multi-Protocol Discovery & MCP Server

function buildMockNbnsReply(name, workgroup) {
  const hdr = Buffer.alloc(12);
  hdr.writeUInt16BE(0x4f49, 0);
  hdr.writeUInt16BE(0x8400, 2); // response
  hdr.writeUInt16BE(1, 6); // answer count
  const qname = Buffer.concat([Buffer.from([0x20, 0x43, 0x4b]), Buffer.alloc(30, 0x41), Buffer.from([0])]);
  const entry1 = Buffer.concat([Buffer.from(name.padEnd(15, ' ').slice(0, 15)), Buffer.from([0x20, 0x04, 0x00])]);
  const entry2 = Buffer.concat([Buffer.from(workgroup.padEnd(15, ' ').slice(0, 15)), Buffer.from([0x00, 0x84, 0x00])]);
  const mac = Buffer.from([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]);
  const rdata = Buffer.concat([Buffer.from([2]), entry1, entry2, mac]);
  const rrMeta = Buffer.alloc(10);
  rrMeta.writeUInt16BE(0x0021, 0); // NBSTAT
  rrMeta.writeUInt16BE(0x0001, 2); // IN
  rrMeta.writeUInt16BE(rdata.length, 8);
  return Buffer.concat([hdr, qname, rrMeta, rdata]);
}

function buildMockPmapDumpReply() {
  const body = Buffer.concat([
    xU32(1), xU32(100003), xU32(3), xU32(6), xU32(2049),
    xU32(1), xU32(100005), xU32(3), xU32(6), xU32(20048),
    xU32(0),
  ]);
  return Buffer.concat([xU32(0x4f494801), xU32(1), xU32(0), xU32(0), xU32(0), xU32(0), body]);
}

test('Multi-protocol discovery merges mDNS, WS-Discovery, NetBIOS NBNS, and ONC-RPC Portmapper', async () => {
  const link = createMockLink({
    mdnsServices: {
      '_smb._tcp': [
        { name: 'Synology NAS', port: 445, addripv4: ['192.168.10.10'], text: [] },
      ],
      '_adisk._tcp': [
        { name: 'Synology NAS', port: 9, addripv4: ['192.168.10.10'], text: ['dk0=adVN=TimeMachine,adVF=0x82'] },
      ],
      '_webdavs._tcp': [
        { name: 'Synology NAS', port: 5006, addripv4: ['192.168.10.10'], text: ['path=/dav'] },
      ],
      '_sftp-ssh._tcp': [
        { name: 'Linux Server', port: 22, addripv4: ['192.168.10.20'], text: [] },
      ],
      '_ftp._tcp': [
        { name: 'Router FTP', port: 21, addripv4: ['192.168.10.1'], text: [] },
      ],
    },
    onDatagram(host, port) {
      if (host === '255.255.255.255' && port === 137) {
        return [{ host: '192.168.10.30', port: 137, data: buildMockNbnsReply('WIN-WORKSTATION', 'WORKGROUP') }];
      }
      if (host === '239.255.255.250' && port === 3702) {
        return [{
          host: '192.168.10.30',
          port: 3702,
          data: Buffer.from('<s:Envelope><s:Body><d:ProbeMatches><d:ProbeMatch><d:Types>wsdp:Device pub:Computer</d:Types><d:XAddrs>http://192.168.10.30:5357/wsd</d:XAddrs></d:ProbeMatch></d:ProbeMatches></s:Body></s:Envelope>'),
        }];
      }
      if (host === '255.255.255.255' && port === 111) {
        return [{ host: '192.168.10.40', port: 111, data: buildMockPmapDumpReply() }];
      }
      return [];
    },
  });

  const found = await discover.discoverAll(link, { timeout: 150 });
  assert.equal(found.length, 5);

  const nas = found.find((x) => x.host === '192.168.10.10');
  assert.ok(nas);
  assert.ok(nas.protocols.includes('smb'));
  assert.ok(nas.protocols.includes('webdavs'));
  assert.deepEqual(nas.shares, ['TimeMachine']);

  const win = found.find((x) => x.host === '192.168.10.30');
  assert.ok(win);
  assert.equal(win.name, 'WIN-WORKSTATION');
  assert.equal(win.workgroup, 'WORKGROUP');
  assert.equal(win.mac, 'aa:bb:cc:dd:ee:ff');
  assert.ok(win.sources.includes('NetBIOS'));
  assert.ok(win.sources.includes('WS-Discovery'));

  const nfsSrv = found.find((x) => x.host === '192.168.10.40');
  assert.ok(nfsSrv);
  assert.equal(nfsSrv.primaryProtocol, 'nfs');
  assert.equal(nfsSrv.endpoints.nfs.port, 2049);
  assert.equal(nfsSrv.endpoints.nfs.mountPort, 20048);
});

test('MCP server exposes discover, list_files, write_text_file, read_text_file, create_folder, rename_path, delete_path', async () => {
  const davFiles = new Map([
    ['/', { isDir: true }],
    ['/hello.txt', { isDir: false, data: Buffer.from('MCP Hello') }],
  ]);
  const davServer = http.createServer((req, res) => {
    const p = decodeURIComponent(req.url.replace(/\/+$/, '')) || '/';
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      if (req.method === 'OPTIONS') { res.writeHead(200, { DAV: '1, 2' }); res.end(); }
      else if (req.method === 'PROPFIND') {
        const depth = req.headers.depth || '1';
        if (depth === '0') { res.writeHead(207); res.end('<d:multistatus xmlns:d="DAV:"></d:multistatus>'); return; }
        const items = [];
        for (const [k, v] of davFiles.entries()) {
          if (k === '/') continue;
          items.push(`<d:response><d:href>${k}</d:href><d:propstat><d:prop><d:resourcetype>${v.isDir ? '<d:collection/>' : ''}</d:resourcetype><d:getcontentlength>${v.data ? v.data.length : 0}</d:getcontentlength></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`);
        }
        res.writeHead(207);
        res.end(`<d:multistatus xmlns:d="DAV:">${items.join('')}</d:multistatus>`);
      } else if (req.method === 'GET') {
        const it = davFiles.get(p);
        if (!it) { res.writeHead(404); res.end(); return; }
        res.writeHead(200); res.end(it.data);
      } else if (req.method === 'PUT') {
        davFiles.set(p, { isDir: false, data: body });
        res.writeHead(201); res.end();
      } else if (req.method === 'MKCOL') {
        davFiles.set(p, { isDir: true });
        res.writeHead(201); res.end();
      } else if (req.method === 'MOVE') {
        const dst = new URL(req.headers.destination).pathname.replace(/\/+$/, '');
        davFiles.set(dst, davFiles.get(p));
        davFiles.delete(p);
        res.writeHead(201); res.end();
      } else if (req.method === 'DELETE') {
        davFiles.delete(p);
        res.writeHead(204); res.end();
      }
    });
  });

  const port = await listenServer(davServer);
  const mcpServer = load('../plugins/com.iotserv.services.netfs/mcp/server.js');
  const endpoint = { host: '127.0.0.1', port, mdnsType: '_webdav._tcp', txt: {} };

  // Monkey-patch linkClient.of inside vm cache? Even simpler: test via NetFsSession or pass mock link via global?
  // Note: mcp/server.js uses linkClient.of({ endpoint, link: endpoint.link }) which needs wx for link HTTP.
  // When endpoint.link is undefined, net.create(link) uses route 'direct' on loopback — verify inferFromEndpoint + MCP tool dispatch!
  const inferred = netfs.inferFromEndpoint(endpoint);
  assert.equal(inferred.protocol, 'webdav');
  assert.equal(inferred.port, port);

  // Verify MCP server module exports call()
  assert.equal(typeof mcpServer.call, 'function');

  // Test full MCP flow with a minimal wx.createTCPSocket shim for direct loopback
  globalThis.wx = {
    createTCPSocket() {
      let sock = null;
      const ev = { connect: [], message: [], error: [], close: [] };
      return {
        onConnect(fn) { ev.connect.push(fn); },
        onMessage(fn) { ev.message.push(fn); },
        onError(fn) { ev.error.push(fn); },
        onClose(fn) { ev.close.push(fn); },
        connect({ address, port: p }) {
          sock = net.createConnection({ host: address, port: p });
          sock.on('connect', () => ev.connect.forEach((f) => f({})));
          sock.on('data', (c) => {
            const ab = c.buffer.slice(c.byteOffset, c.byteOffset + c.byteLength);
            ev.message.forEach((f) => f({ message: ab }));
          });
          sock.on('error', (e) => ev.error.forEach((f) => f({ errMsg: e.message })));
          sock.on('close', () => ev.close.forEach((f) => f({})));
        },
        write(data) { sock.write(Buffer.from(bytes.of(data))); },
        close() { if (sock) sock.destroy(); },
      };
    },
  };

  try {
    const listed = await mcpServer.call('list_files', { path: '/' }, endpoint);
    assert.equal(listed.count, 1);
    assert.equal(listed.entries[0].name, 'hello.txt');

    const readRes = await mcpServer.call('read_text_file', { path: '/hello.txt' }, endpoint);
    assert.equal(readRes.content, 'MCP Hello');

    await mcpServer.call('write_text_file', { path: '/ai.txt', content: 'AI Created' }, endpoint);
    assert.equal((await mcpServer.call('read_text_file', { path: '/ai.txt' }, endpoint)).content, 'AI Created');

    await mcpServer.call('create_folder', { path: '/ai_dir' }, endpoint);
    await mcpServer.call('rename_path', { old_path: '/ai.txt', new_path: '/ai2.txt' }, endpoint);
    await mcpServer.call('delete_path', { path: '/ai2.txt' }, endpoint);
    const listed2 = await mcpServer.call('list_files', { path: '/' }, endpoint);
    assert.deepEqual(listed2.entries.map((e) => e.name), ['ai_dir', 'hello.txt']);
  } finally {
    delete globalThis.wx;
    await closeServer(davServer);
  }
});

test('NetFS edge cases: WebDAV 0-byte Range 416, IPv6 host bracketing, and deferred SMB clientGuid RNG', async () => {
  const seenHeaders = [];
  const fakeNet = {
    request(opts) {
      seenHeaders.push(opts);
      if (opts.method === 'GET') {
        return Promise.resolve({ status: 416, headers: { 'content-range': 'bytes */0' }, body: new Uint8Array(0) });
      }
      return Promise.resolve({ status: 204, headers: {}, body: new Uint8Array(0) });
    },
  };
  const dav = new webdav.WebDavClient(fakeNet, { host: 'fe80::1', port: 8080 });
  const empty = await dav.readFile('/empty.txt', { maxBytes: 1024 });
  assert.equal(empty.length, 0);

  await dav.rename('/a.txt', '/b.txt');
  assert.equal(seenHeaders[1].headers.Destination, 'http://[fe80::1]:8080/b.txt');

  const s3c = new s3.S3Client(fakeNet, { host: '2001:db8::1', port: 9000 });
  assert.equal(s3c._hostHeader(), '[2001:db8::1]:9000');

  const smbClient = new smb.SmbClient(fakeNet, { host: '127.0.0.1' });
  assert.equal(smbClient.clientGuid, null);
});
