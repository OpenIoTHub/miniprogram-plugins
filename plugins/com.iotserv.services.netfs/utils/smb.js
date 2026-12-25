// Pure-JS SMB2 / SMB3 (MS-SMB2) client over libs/net TCP.
// Supports:
// - Dialects 2.0.2, 2.1, 3.0, 3.0.2, 3.1.1 (with Preauth Integrity context)
// - SPNEGO + NTLMv2 authentication (pure-JS MD4 + HMAC-MD5) and Guest/Anonymous login
// - SMB2 HMAC-SHA256 signing & SMB3 AES-128-CMAC signing (RFC 4493 + SP800-108 KDF)
// - Automatic share enumeration via IPC$ named pipe \srvsvc DCE/RPC NetShareEnumAll (opnum 15, level 1)
// - Full file/directory/volume ops: listDir, stat, statFs, readFile, writeFile, mkdir, rename, remove

'use strict';

var bytes = require('./libs/bytes/bytes.js');
var cryptoHash = require('./libs/crypto/hash.js');
var cryptoAes = require('./libs/crypto/aes.js');
var cryptoRand = require('./libs/crypto/random.js');
var streamUtil = require('./stream.js');

var SMB2_MAGIC = [0xfe, 0x53, 0x4d, 0x42];

var CMD_NEGOTIATE = 0x0000;
var CMD_SESSION_SETUP = 0x0001;
var CMD_LOGOFF = 0x0002;
var CMD_TREE_CONNECT = 0x0003;
var CMD_TREE_DISCONNECT = 0x0004;
var CMD_CREATE = 0x0005;
var CMD_CLOSE = 0x0006;
var CMD_READ = 0x0008;
var CMD_WRITE = 0x0009;
var CMD_IOCTL = 0x000b;
var CMD_QUERY_DIRECTORY = 0x000e;
var CMD_QUERY_INFO = 0x0010;
var CMD_SET_INFO = 0x0011;

var STATUS_SUCCESS = 0x00000000;
var STATUS_MORE_PROCESSING_REQUIRED = 0xc0000016;
var STATUS_NO_MORE_FILES = 0x80000006;
var STATUS_END_OF_FILE = 0xc0000011;
var STATUS_ACCESS_DENIED = 0xc0000022;
var STATUS_OBJECT_NAME_NOT_FOUND = 0xc0000034;
var STATUS_OBJECT_PATH_NOT_FOUND = 0xc000003a;
var STATUS_LOGON_FAILURE = 0xc000006d;
var STATUS_PENDING = 0x00000103;

var SMB2_FLAGS_SIGNED = 0x00000008;
var SMB2_SIGNING_REQUIRED = 0x0002;

var FSCTL_PIPE_TRANSCEIVE = 0x0011c017;

// ------------------------------------------------------------------ Binary helpers

function u16le(buf, off) {
  return buf[off] | (buf[off + 1] << 8);
}

function u32le(buf, off) {
  return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;
}

function u64le(buf, off) {
  return u32le(buf, off) + u32le(buf, off + 4) * 4294967296;
}

function w16le(buf, off, val) {
  buf[off] = val & 0xff;
  buf[off + 1] = (val >>> 8) & 0xff;
}

function w32le(buf, off, val) {
  buf[off] = val & 0xff;
  buf[off + 1] = (val >>> 8) & 0xff;
  buf[off + 2] = (val >>> 16) & 0xff;
  buf[off + 3] = (val >>> 24) & 0xff;
}

function w64le(buf, off, val) {
  var lo = val % 4294967296;
  var hi = Math.floor(val / 4294967296);
  w32le(buf, off, lo >>> 0);
  w32le(buf, off + 4, hi >>> 0);
}

function w32be(buf, off, val) {
  buf[off] = (val >>> 24) & 0xff;
  buf[off + 1] = (val >>> 16) & 0xff;
  buf[off + 2] = (val >>> 8) & 0xff;
  buf[off + 3] = val & 0xff;
}

function encodeUtf16le(str) {
  var s = String(str || '');
  var out = new Uint8Array(s.length * 2);
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    out[i * 2] = c & 0xff;
    out[i * 2 + 1] = (c >>> 8) & 0xff;
  }
  return out;
}

function decodeUtf16le(buf, off, len) {
  var start = off || 0;
  var end = len !== undefined ? start + len : buf.length;
  var chars = [];
  for (var i = start; i + 1 < end; i += 2) {
    var code = buf[i] | (buf[i + 1] << 8);
    if (code === 0) break;
    chars.push(String.fromCharCode(code));
  }
  return chars.join('');
}

function filetimeToMs(buf, off) {
  var ticks = u64le(buf, off);
  if (!ticks) return 0;
  // Windows FILETIME: 100ns intervals since 1601-01-01
  var ms = Math.floor(ticks / 10000) - 11644473600000;
  return ms > 0 ? ms : 0;
}

function nowFiletimeBytes() {
  var ms = Date.now() + 11644473600000;
  var ticks = ms * 10000;
  var out = new Uint8Array(8);
  w64le(out, 0, ticks);
  return out;
}

// ------------------------------------------------------------------ Pure-JS MD4 (RFC 1320)

function rol32(x, s) {
  return ((x << s) | (x >>> (32 - s))) >>> 0;
}

function md4(input) {
  var msg = bytes.of(input);
  var bitLenLo = (msg.length << 3) >>> 0;
  var bitLenHi = (msg.length >>> 29) >>> 0;
  var padLen = ((56 - ((msg.length + 1) % 64)) + 64) % 64;
  var padded = new Uint8Array(msg.length + 1 + padLen + 8);
  padded.set(msg, 0);
  padded[msg.length] = 0x80;
  w32le(padded, padded.length - 8, bitLenLo);
  w32le(padded, padded.length - 4, bitLenHi);

  var a = 0x67452301;
  var b = 0xefcdab89;
  var c = 0x98badcfe;
  var d = 0x10325476;
  var X = new Uint32Array(16);

  var R1 = [3, 7, 11, 19];
  var R2 = [3, 5, 9, 13];
  var R3 = [3, 9, 11, 15];
  var I3 = [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15];

  for (var offset = 0; offset < padded.length; offset += 64) {
    for (var j = 0; j < 16; j++) X[j] = u32le(padded, offset + j * 4);
    var aa = a;
    var bb = b;
    var cc = c;
    var dd = d;

    for (var i = 0; i < 16; i++) {
      var f = ((b & c) | (~b & d)) >>> 0;
      var t = rol32((a + f + X[i]) >>> 0, R1[i & 3]);
      a = d; d = c; c = b; b = t;
    }
    for (var k = 0; k < 16; k++) {
      var idx2 = ((k & 3) << 2) + (k >>> 2);
      var g = ((b & c) | (b & d) | (c & d)) >>> 0;
      var t2 = rol32((a + g + X[idx2] + 0x5a827999) >>> 0, R2[k & 3]);
      a = d; d = c; c = b; b = t2;
    }
    for (var m = 0; m < 16; m++) {
      var h = (b ^ c ^ d) >>> 0;
      var t3 = rol32((a + h + X[I3[m]] + 0x6ed9eba1) >>> 0, R3[m & 3]);
      a = d; d = c; c = b; b = t3;
    }

    a = (a + aa) >>> 0;
    b = (b + bb) >>> 0;
    c = (c + cc) >>> 0;
    d = (d + dd) >>> 0;
  }

  var out = new Uint8Array(16);
  w32le(out, 0, a);
  w32le(out, 4, b);
  w32le(out, 8, c);
  w32le(out, 12, d);
  return out;
}

// ------------------------------------------------------------------ AES-128-CMAC (RFC 4493) & SP800-108 KDF

function leftShift128(block) {
  var out = new Uint8Array(16);
  var carry = 0;
  for (var i = 15; i >= 0; i--) {
    out[i] = ((block[i] << 1) | carry) & 0xff;
    carry = (block[i] & 0x80) ? 1 : 0;
  }
  return out;
}

function aes128Cmac(key16, message) {
  var key = cryptoAes.create(key16.subarray(0, 16));
  var zero = new Uint8Array(16);
  var L = new Uint8Array(16);
  key.encryptBlock(zero, 0, L, 0);

  var K1 = leftShift128(L);
  if (L[0] & 0x80) K1[15] ^= 0x87;
  var K2 = leftShift128(K1);
  if (K1[0] & 0x80) K2[15] ^= 0x87;

  var msg = bytes.of(message);
  var n = Math.ceil(msg.length / 16);
  var complete = n > 0 && msg.length % 16 === 0;
  if (n === 0) n = 1;

  var last = new Uint8Array(16);
  var lastStart = (n - 1) * 16;
  var rem = msg.length - lastStart;
  if (complete) {
    for (var i = 0; i < 16; i++) last[i] = msg[lastStart + i] ^ K1[i];
  } else {
    for (var j = 0; j < rem; j++) last[j] = msg[lastStart + j];
    last[rem] = 0x80;
    for (var k = 0; k < 16; k++) last[k] ^= K2[k];
  }

  var X = new Uint8Array(16);
  var Y = new Uint8Array(16);
  for (var b = 0; b < n - 1; b++) {
    for (var p = 0; p < 16; p++) Y[p] = X[p] ^ msg[b * 16 + p];
    key.encryptBlock(Y, 0, X, 0);
  }
  for (var q = 0; q < 16; q++) Y[q] = X[q] ^ last[q];
  var T = new Uint8Array(16);
  key.encryptBlock(Y, 0, T, 0);
  return T;
}

function smb3Kdf(sessionKey, labelStr, contextBytes) {
  var label = bytes.fromText(labelStr + '\0');
  var ctx = bytes.of(contextBytes);
  var input = new Uint8Array(4 + label.length + 1 + ctx.length + 4);
  w32be(input, 0, 1);
  input.set(label, 4);
  input[4 + label.length] = 0;
  input.set(ctx, 5 + label.length);
  w32be(input, 5 + label.length + ctx.length, 128);
  return cryptoHash.hmac('sha256', sessionKey.subarray(0, 16), input).subarray(0, 16);
}

// ------------------------------------------------------------------ SPNEGO / ASN.1 DER & NTLMSSP

function derLen(n) {
  if (n < 0x80) return new Uint8Array([n]);
  if (n < 0x100) return new Uint8Array([0x81, n]);
  return new Uint8Array([0x82, (n >>> 8) & 0xff, n & 0xff]);
}

function derWrap(tag, content) {
  var c = bytes.of(content);
  var l = derLen(c.length);
  var out = new Uint8Array(1 + l.length + c.length);
  out[0] = tag;
  out.set(l, 1);
  out.set(c, 1 + l.length);
  return out;
}

// OID 1.3.6.1.5.5.2 (SPNEGO)
var OID_SPNEGO = new Uint8Array([0x06, 0x06, 0x2b, 0x06, 0x01, 0x05, 0x05, 0x02]);
// OID 1.3.6.1.4.1.311.2.2.10 (NTLMSSP)
var OID_NTLMSSP = new Uint8Array([0x06, 0x0a, 0x2b, 0x06, 0x01, 0x04, 0x01, 0x82, 0x37, 0x02, 0x02, 0x0a]);

function wrapSpnegoInit(ntlmToken) {
  var mechTypes = derWrap(0xa0, derWrap(0x30, OID_NTLMSSP));
  var mechToken = derWrap(0xa2, derWrap(0x04, ntlmToken));
  var negTokenInit = derWrap(0xa0, derWrap(0x30, bytes.concat(mechTypes, mechToken)));
  return derWrap(0x60, bytes.concat(OID_SPNEGO, negTokenInit));
}

function wrapSpnegoResp(ntlmToken) {
  var respToken = derWrap(0xa2, derWrap(0x04, ntlmToken));
  return derWrap(0xa1, derWrap(0x30, respToken));
}

var NTLMSSP_SIG = new Uint8Array([0x4e, 0x54, 0x4c, 0x4d, 0x53, 0x53, 0x50, 0x00]); // "NTLMSSP\0"

function extractNtlmChallenge(secBuf) {
  var idx = bytes.indexOf(secBuf, NTLMSSP_SIG);
  if (idx < 0) return null;
  var msg = secBuf.subarray(idx);
  if (msg.length < 32 || u32le(msg, 8) !== 2) return null;
  var targetNameLen = u16le(msg, 12);
  var targetNameOff = u32le(msg, 16);
  var flags = u32le(msg, 20);
  var serverChallenge = msg.slice(24, 32);
  var targetInfo = new Uint8Array(0);
  if (msg.length >= 48) {
    var tiLen = u16le(msg, 40);
    var tiOff = u32le(msg, 44);
    if (tiLen > 0 && tiOff + tiLen <= msg.length) {
      targetInfo = msg.slice(tiOff, tiOff + tiLen);
    }
  }
  var targetName =
    targetNameLen > 0 && targetNameOff + targetNameLen <= msg.length
      ? decodeUtf16le(msg, targetNameOff, targetNameLen)
      : '';
  return {
    flags: flags,
    serverChallenge: serverChallenge,
    targetName: targetName,
    targetInfo: targetInfo,
  };
}

function buildNtlmNegotiate() {
  var flags =
    0x00000001 | // NTLMSSP_NEGOTIATE_UNICODE
    0x00000200 | // NTLMSSP_NEGOTIATE_NTLM
    0x00008000 | // NTLMSSP_NEGOTIATE_ALWAYS_SIGN
    0x00080000 | // NTLMSSP_NEGOTIATE_EXTENDED_SESSIONSECURITY
    0x20000000 | // NTLMSSP_NEGOTIATE_128
    0x80000000; // NTLMSSP_NEGOTIATE_56
  var out = new Uint8Array(32);
  out.set(NTLMSSP_SIG, 0);
  w32le(out, 8, 1);
  w32le(out, 12, flags >>> 0);
  return out;
}

function buildNtlmAuthenticate(challenge, creds) {
  var username = String((creds && creds.username) || '');
  var password = String((creds && creds.password) || '');
  var domain = String((creds && creds.domain) || '');

  var flags =
    0x00000001 | // UNICODE
    0x00000200 | // NTLM
    0x00008000 | // ALWAYS_SIGN
    0x00080000 | // EXTENDED_SESSIONSECURITY
    0x20000000 | // 128
    0x80000000; // 56

  var lmResp = new Uint8Array(0);
  var ntResp = new Uint8Array(0);
  var sessionKey = new Uint8Array(16);

  var domainBytes = encodeUtf16le(domain);
  var userBytes = encodeUtf16le(username);
  var workstationBytes = encodeUtf16le('OPENIOTHUB');

  if (username) {
    var ntHash = md4(encodeUtf16le(password));
    var identity = encodeUtf16le(username.toUpperCase() + domain);
    var responseKeyNT = cryptoHash.hmac('md5', ntHash, identity);

    var clientChallenge = cryptoRand.bytes(8);
    // Extract server timestamp (AvId=7) if present in targetInfo, else current time
    var timestamp = nowFiletimeBytes();
    if (challenge.targetInfo && challenge.targetInfo.length >= 4) {
      var p = 0;
      while (p + 4 <= challenge.targetInfo.length) {
        var avId = u16le(challenge.targetInfo, p);
        var avLen = u16le(challenge.targetInfo, p + 2);
        if (avId === 0) break;
        if (avId === 7 && avLen === 8 && p + 4 + avLen <= challenge.targetInfo.length) {
          timestamp = challenge.targetInfo.slice(p + 4, p + 12);
          break;
        }
        p += 4 + avLen;
      }
    }

    var ti = challenge.targetInfo && challenge.targetInfo.length > 0 ? challenge.targetInfo : new Uint8Array([0, 0, 0, 0]);
    var temp = new Uint8Array(28 + ti.length + 4);
    temp[0] = 1; // RespType
    temp[1] = 1; // HiRespType
    temp.set(timestamp, 8);
    temp.set(clientChallenge, 16);
    temp.set(ti, 28);

    var ntProofStr = cryptoHash.hmac('md5', responseKeyNT, bytes.concat(challenge.serverChallenge, temp));
    ntResp = bytes.concat(ntProofStr, temp);
    lmResp = new Uint8Array(24);
    sessionKey = cryptoHash.hmac('md5', responseKeyNT, ntProofStr);
  }

  var headerLen = 72;
  var offDomain = headerLen;
  var offUser = offDomain + domainBytes.length;
  var offWs = offUser + userBytes.length;
  var offLm = offWs + workstationBytes.length;
  var offNt = offLm + lmResp.length;
  var offKey = offNt + ntResp.length;

  var out = new Uint8Array(offKey);
  out.set(NTLMSSP_SIG, 0);
  w32le(out, 8, 3); // Type 3

  // LM response fields
  w16le(out, 12, lmResp.length);
  w16le(out, 14, lmResp.length);
  w32le(out, 16, offLm);
  // NT response fields
  w16le(out, 20, ntResp.length);
  w16le(out, 22, ntResp.length);
  w32le(out, 24, offNt);
  // Domain
  w16le(out, 28, domainBytes.length);
  w16le(out, 30, domainBytes.length);
  w32le(out, 32, offDomain);
  // User
  w16le(out, 36, userBytes.length);
  w16le(out, 38, userBytes.length);
  w32le(out, 40, offUser);
  // Workstation
  w16le(out, 44, workstationBytes.length);
  w16le(out, 46, workstationBytes.length);
  w32le(out, 48, offWs);
  // EncryptedRandomSessionKey (empty; KEY_EXCH not negotiated)
  w16le(out, 52, 0);
  w16le(out, 54, 0);
  w32le(out, 56, offKey);
  // Flags
  w32le(out, 60, flags >>> 0);

  out.set(domainBytes, offDomain);
  out.set(userBytes, offUser);
  out.set(workstationBytes, offWs);
  out.set(lmResp, offLm);
  out.set(ntResp, offNt);

  return { token: out, sessionKey: sessionKey };
}

// ------------------------------------------------------------------ DCE/RPC srvsvc NetShareEnumAll

var UUID_SRVSVC = new Uint8Array([
  0xc8, 0x4f, 0x32, 0x4b, 0x70, 0x16, 0xd3, 0x01,
  0x12, 0x78, 0x5a, 0x47, 0xbf, 0x6e, 0xe1, 0x88,
]);
var UUID_NDR = new Uint8Array([
  0x04, 0x5d, 0x88, 0x8a, 0xeb, 0x1c, 0xc9, 0x11,
  0x9f, 0xe8, 0x08, 0x00, 0x2b, 0x10, 0x48, 0x60,
]);

function buildDceRpcBind(callId) {
  var buf = new Uint8Array(72);
  buf[0] = 5; // rpc_vers
  buf[1] = 0; // rpc_vers_minor
  buf[2] = 11; // PTYPE = Bind
  buf[3] = 0x03; // PFC_FIRST_FRAG | PFC_LAST_FRAG
  buf[4] = 0x10; // Little-endian ASCII/IEEE
  w16le(buf, 8, 72); // frag_length
  w32le(buf, 12, callId || 1);
  w16le(buf, 16, 4280); // max_xmit_frag
  w16le(buf, 18, 4280); // max_recv_frag
  w32le(buf, 20, 0); // assoc_group_id
  buf[24] = 1; // num_context_items
  w16le(buf, 28, 0); // context_id
  buf[30] = 1; // num_trans_items
  buf.set(UUID_SRVSVC, 32);
  w16le(buf, 48, 3); // srvsvc v3.0
  w16le(buf, 50, 0);
  buf.set(UUID_NDR, 52);
  w32le(buf, 68, 2); // NDR v2.0
  return buf;
}

function buildNetShareEnumAllReq(host, callId) {
  // NDR stub for NetShareEnumAll(server_unc, level=1, container=NULL, prefmaxlen=0xffffffff, resume=0)
  var unc = '\\\\' + String(host || '') + '\0';
  var uncBytes = encodeUtf16le(unc);
  var pad = (4 - (uncBytes.length % 4)) % 4;
  var stubLen = 16 + uncBytes.length + pad + 32;
  var stub = new Uint8Array(stubLen);
  var off = 0;
  w32le(stub, off, 0x00020000); off += 4; // referent id for server_unc
  w32le(stub, off, unc.length); off += 4; // max_count
  w32le(stub, off, 0); off += 4; // offset
  w32le(stub, off, unc.length); off += 4; // actual_count
  stub.set(uncBytes, off); off += uncBytes.length + pad;
  w32le(stub, off, 1); off += 4; // info_struct.level = 1
  w32le(stub, off, 1); off += 4; // union switch = 1
  w32le(stub, off, 0x00020004); off += 4; // referent id for Level1
  w32le(stub, off, 0); off += 4; // entries_read = 0
  w32le(stub, off, 0); off += 4; // array ptr = NULL
  w32le(stub, off, 0xffffffff); off += 4; // prefmaxlen = MAX
  w32le(stub, off, 0x00020008); off += 4; // referent id for resume_handle
  w32le(stub, off, 0); off += 4; // resume_handle = 0

  var hdr = new Uint8Array(24);
  hdr[0] = 5;
  hdr[1] = 0;
  hdr[2] = 0; // PTYPE = Request
  hdr[3] = 0x03; // FIRST | LAST
  hdr[4] = 0x10;
  w16le(hdr, 8, 24 + stub.length);
  w32le(hdr, 12, callId || 2);
  w32le(hdr, 16, stub.length);
  w16le(hdr, 20, 0); // context_id
  w16le(hdr, 22, 15); // opnum = 15 (NetShareEnumAll)
  return bytes.concat(hdr, stub);
}

function parseNetShareEnumAllResp(pdu) {
  if (!pdu || pdu.length < 48 || pdu[2] !== 2) return [];
  var stub = pdu.subarray(24);
  if (stub.length < 28) return [];
  var off = 0;
  var level = u32le(stub, off); off += 4;
  if (level !== 1) return [];
  off += 4; // union switch
  var ctrPtr = u32le(stub, off); off += 4;
  if (!ctrPtr) return [];
  var count = u32le(stub, off); off += 4;
  var arrPtr = u32le(stub, off); off += 4;
  if (!arrPtr || count === 0 || count > 2048) return [];
  var maxCount = u32le(stub, off); off += 4;
  if (maxCount < count) count = maxCount;

  var descriptors = [];
  for (var i = 0; i < count; i++) {
    if (off + 12 > stub.length) break;
    var namePtr = u32le(stub, off);
    var shareType = u32le(stub, off + 4);
    var remarkPtr = u32le(stub, off + 8);
    off += 12;
    descriptors.push({ namePtr: namePtr, shareType: shareType, remarkPtr: remarkPtr });
  }

  function readNdrWString() {
    if (off + 12 > stub.length) return '';
    // max_count, offset, actual_count
    off += 8;
    var actual = u32le(stub, off);
    off += 4;
    var byteLen = actual * 2;
    if (off + byteLen > stub.length) return '';
    var s = decodeUtf16le(stub, off, byteLen);
    off += byteLen;
    var pad = (4 - (off % 4)) % 4;
    off += pad;
    return s;
  }

  var shares = [];
  for (var j = 0; j < descriptors.length; j++) {
    var d = descriptors[j];
    var name = d.namePtr ? readNdrWString() : '';
    var remark = d.remarkPtr ? readNdrWString() : '';
    var baseType = d.shareType & 0x0fffffff;
    var isSpecial = (d.shareType & 0x80000000) !== 0;
    var typeLabel =
      baseType === 0 ? 'disk' : baseType === 1 ? 'print' : baseType === 3 ? 'ipc' : 'other';
    if (name) {
      shares.push({
        name: name,
        type: typeLabel,
        special: isSpecial || name.charAt(name.length - 1) === '$',
        remark: remark,
      });
    }
  }
  return shares;
}

// ------------------------------------------------------------------ SMB2/3 Client

function SmbClient(netClient, opts) {
  var o = opts || {};
  this.net = netClient;
  this.host = o.host;
  this.port = o.port || 445;
  this.username = o.username || '';
  this.password = o.password || '';
  this.domain = o.domain || '';
  this.share = o.share || '';
  this.timeout = o.timeout || 15000;

  this.stream = null;
  this.messageId = 0;
  this.sessionId = new Uint8Array(8);
  this.treeId = 0;
  this.dialect = 0;
  this.maxReadSize = 65536;
  this.maxWriteSize = 65536;
  this.maxTransactSize = 65536;
  this.requireSigning = false;
  this.sessionKey = null;
  this.signingKey = null;
  this.preauthHash = new Uint8Array(64);
  this.clientGuid = null;
  this.connected = false;
  this.mountedShare = '';
}

SmbClient.prototype._updatePreauth = function (msg) {
  if (this.dialect === 0 || this.dialect === 0x0311) {
    this.preauthHash = cryptoHash.sha512(bytes.concat(this.preauthHash, msg));
  }
};

SmbClient.prototype._buildHeader = function (command, treeId, creditCharge, flags) {
  var hdr = new Uint8Array(64);
  hdr.set(SMB2_MAGIC, 0);
  w16le(hdr, 4, 64); // StructureSize
  w16le(hdr, 6, creditCharge || 1);
  w16le(hdr, 12, command);
  w16le(hdr, 14, 32); // CreditRequest
  w32le(hdr, 16, flags || 0);
  w64le(hdr, 24, this.messageId);
  this.messageId += creditCharge || 1;
  w32le(hdr, 36, treeId !== undefined ? treeId : this.treeId);
  hdr.set(this.sessionId, 40);
  return hdr;
};

SmbClient.prototype._signMessage = function (msg) {
  if (!this.signingKey) return;
  w32le(msg, 16, (u32le(msg, 16) | SMB2_FLAGS_SIGNED) >>> 0);
  for (var i = 48; i < 64; i++) msg[i] = 0;
  var sig;
  if (this.dialect >= 0x0300) {
    sig = aes128Cmac(this.signingKey, msg);
  } else {
    sig = cryptoHash.hmac('sha256', this.signingKey, msg).subarray(0, 16);
  }
  msg.set(sig.subarray(0, 16), 48);
};

SmbClient.prototype._sendRecv = function (command, body, opts) {
  var self = this;
  var o = opts || {};
  var hdr = this._buildHeader(command, o.treeId, o.creditCharge || 1, o.flags || 0);
  var msg = bytes.concat(hdr, body);
  if (this.requireSigning && this.signingKey && !o.skipSign) {
    this._signMessage(msg);
  }
  if (o.trackPreauth) this._updatePreauth(msg);

  var frame = new Uint8Array(4 + msg.length);
  w32be(frame, 0, msg.length);
  frame.set(msg, 4);
  this.stream.write(frame);

  function readOne() {
    return self.stream.readExact(4, self.timeout).then(function (lenBuf) {
      var len = ((lenBuf[1] << 16) | (lenBuf[2] << 8) | lenBuf[3]) >>> 0;
      if (len < 64 || len > 16 * 1024 * 1024) {
        throw streamUtil.makeError('protocol', 'Invalid SMB2 frame length: ' + len);
      }
      return self.stream.readExact(len, self.timeout).then(function (resp) {
        if (resp[0] !== 0xfe || resp[1] !== 0x53 || resp[2] !== 0x4d || resp[3] !== 0x42) {
          throw streamUtil.makeError('protocol', 'Invalid SMB2 response magic');
        }
        var status = u32le(resp, 8);
        // Handle interim STATUS_PENDING response
        if (status === STATUS_PENDING) {
          return readOne();
        }
        if (o.trackPreauth && (command === CMD_NEGOTIATE || status === STATUS_MORE_PROCESSING_REQUIRED)) {
          self._updatePreauth(resp);
        }
        return {
          status: status,
          command: u16le(resp, 12),
          flags: u32le(resp, 16),
          treeId: u32le(resp, 36),
          sessionId: resp.slice(40, 48),
          raw: resp,
          body: resp.subarray(64),
        };
      });
    });
  }
  return readOne();
};

SmbClient.prototype._checkStatus = function (resp, opName) {
  if (resp.status === STATUS_SUCCESS) return resp;
  var hex = '0x' + resp.status.toString(16).padStart(8, '0');
  if (resp.status === STATUS_LOGON_FAILURE) {
    throw streamUtil.makeError('auth', 'SMB authentication failed (' + hex + ')');
  }
  if (resp.status === STATUS_ACCESS_DENIED) {
    throw streamUtil.makeError('permission', 'SMB access denied for ' + opName + ' (' + hex + ')');
  }
  if (resp.status === STATUS_OBJECT_NAME_NOT_FOUND || resp.status === STATUS_OBJECT_PATH_NOT_FOUND) {
    throw streamUtil.makeError('not_found', 'SMB path not found for ' + opName + ' (' + hex + ')');
  }
  throw streamUtil.makeError('protocol', 'SMB ' + opName + ' failed: NTSTATUS ' + hex);
};

SmbClient.prototype.connect = function () {
  var self = this;
  return cryptoRand
    .ready(this.net && this.net.link)
    .then(function () {
      if (!self.clientGuid) self.clientGuid = cryptoRand.bytes(16);
      return streamUtil.TcpStream.connect(self.net, self.host, self.port, { timeout: self.timeout });
    })
    .then(function (s) {
      self.stream = s;
      return self._negotiate();
    })
    .then(function () {
      return self._sessionSetup();
    })
    .then(function () {
      self.connected = true;
      return {
        dialect: '0x' + self.dialect.toString(16).padStart(4, '0'),
        signingRequired: self.requireSigning,
        maxReadSize: self.maxReadSize,
        maxWriteSize: self.maxWriteSize,
      };
    });
};

SmbClient.prototype._negotiate = function () {
  var self = this;
  var dialects = [0x0202, 0x0210, 0x0300, 0x0302, 0x0311];
  // Fixed part = 36 bytes + 5 dialects (10 bytes) = 46 bytes; pad to 8-byte boundary (48) -> ctxOffset = 64 + 48 = 112
  var preauthData = new Uint8Array(38);
  w16le(preauthData, 0, 1); // HashAlgorithmCount = 1
  w16le(preauthData, 2, 32); // SaltLength = 32
  w16le(preauthData, 4, 0x0001); // SHA-512
  preauthData.set(cryptoRand.bytes(32), 6);

  var ctx = new Uint8Array(8 + preauthData.length);
  w16le(ctx, 0, 0x0001); // SMB2_PREAUTH_INTEGRITY_CAPABILITIES
  w16le(ctx, 2, preauthData.length);
  ctx.set(preauthData, 8);

  var body = new Uint8Array(48 + ctx.length);
  w16le(body, 0, 36); // StructureSize
  w16le(body, 2, dialects.length);
  w16le(body, 4, 0x0001); // SecurityMode: SigningEnabled
  w32le(body, 8, 0x00000001); // Capabilities: DFS
  if (!this.clientGuid) this.clientGuid = cryptoRand.bytes(16);
  body.set(this.clientGuid, 12);
  w32le(body, 28, 64 + 48); // NegotiateContextOffset
  w16le(body, 32, 1); // NegotiateContextCount
  for (var i = 0; i < dialects.length; i++) {
    w16le(body, 36 + i * 2, dialects[i]);
  }
  body.set(ctx, 48);

  return this._sendRecv(CMD_NEGOTIATE, body, { skipSign: true, trackPreauth: true }).then(function (resp) {
    self._checkStatus(resp, 'NEGOTIATE');
    var b = resp.body;
    self.requireSigning = (u16le(b, 2) & SMB2_SIGNING_REQUIRED) !== 0;
    self.dialect = u16le(b, 4);
    self.maxTransactSize = Math.min(u32le(b, 28) || 65536, 1024 * 1024);
    self.maxReadSize = Math.min(u32le(b, 32) || 65536, 65536);
    self.maxWriteSize = Math.min(u32le(b, 36) || 65536, 65536);
  });
};

SmbClient.prototype._sessionSetup = function () {
  var self = this;
  var negToken = wrapSpnegoInit(buildNtlmNegotiate());
  var body1 = new Uint8Array(24 + negToken.length);
  w16le(body1, 0, 25); // StructureSize
  body1[2] = 0; // Flags
  body1[3] = 0x01; // SecurityMode: SigningEnabled
  w32le(body1, 4, 0); // Capabilities
  w32le(body1, 8, 0); // Channel
  w16le(body1, 12, 64 + 24); // SecurityBufferOffset
  w16le(body1, 14, negToken.length);
  body1.set(negToken, 24);

  return this._sendRecv(CMD_SESSION_SETUP, body1, { skipSign: true, trackPreauth: true }).then(function (resp1) {
    self.sessionId = resp1.sessionId;
    if (resp1.status === STATUS_SUCCESS) {
      return;
    }
    if (resp1.status !== STATUS_MORE_PROCESSING_REQUIRED) {
      self._checkStatus(resp1, 'SESSION_SETUP(1)');
    }
    var secOff = u16le(resp1.body, 4);
    var secLen = u16le(resp1.body, 6);
    var secBuf = resp1.raw.subarray(secOff, secOff + secLen);
    var challenge = extractNtlmChallenge(secBuf);
    if (!challenge) {
      throw streamUtil.makeError('auth', 'SMB server did not offer NTLMSSP authentication');
    }
    var auth = buildNtlmAuthenticate(challenge, {
      username: self.username,
      password: self.password,
      domain: self.domain || challenge.targetName || '',
    });
    var authSpnego = wrapSpnegoResp(auth.token);
    var body2 = new Uint8Array(24 + authSpnego.length);
    w16le(body2, 0, 25);
    body2[3] = 0x01;
    w16le(body2, 12, 64 + 24);
    w16le(body2, 14, authSpnego.length);
    body2.set(authSpnego, 24);

    return self._sendRecv(CMD_SESSION_SETUP, body2, { skipSign: true, trackPreauth: true }).then(function (resp2) {
      self._checkStatus(resp2, 'SESSION_SETUP(2)');
      self.sessionId = resp2.sessionId;
      var sessFlags = u16le(resp2.body, 2);
      var isGuestOrAnon = (sessFlags & 0x0003) !== 0;
      if (!isGuestOrAnon && self.username && auth.sessionKey) {
        self.sessionKey = auth.sessionKey;
        if (self.dialect === 0x0311) {
          self.signingKey = smb3Kdf(self.sessionKey, 'SMBSigningKey', self.preauthHash);
        } else if (self.dialect >= 0x0300) {
          self.signingKey = smb3Kdf(self.sessionKey, 'SMB2AESCMAC', bytes.fromText('SmbSign\0'));
        } else {
          self.signingKey = self.sessionKey;
        }
      }
    });
  });
};

SmbClient.prototype._treeConnect = function (shareName) {
  var self = this;
  var unc = '\\\\' + this.host + '\\' + shareName;
  var pathBytes = encodeUtf16le(unc);
  var body = new Uint8Array(8 + pathBytes.length);
  w16le(body, 0, 9); // StructureSize
  w16le(body, 4, 64 + 8); // PathOffset
  w16le(body, 6, pathBytes.length);
  body.set(pathBytes, 8);
  return this._sendRecv(CMD_TREE_CONNECT, body, { treeId: 0 }).then(function (resp) {
    self._checkStatus(resp, 'TREE_CONNECT(' + shareName + ')');
    return resp.treeId;
  });
};

SmbClient.prototype._treeDisconnect = function (treeId) {
  var body = new Uint8Array(4);
  w16le(body, 0, 4);
  return this._sendRecv(CMD_TREE_DISCONNECT, body, { treeId: treeId }).catch(function () {
    return null;
  });
};

SmbClient.prototype.useShare = function (shareName) {
  var self = this;
  var target = String(shareName || '').replace(/^[/\\]+|[/\\]+$/g, '');
  if (!target) {
    return Promise.reject(streamUtil.makeError('bad_request', 'SMB share name is required'));
  }
  var prev = this.treeId;
  var disc = prev ? this._treeDisconnect(prev) : Promise.resolve();
  return disc.then(function () {
    return self._treeConnect(target).then(function (tid) {
      self.treeId = tid;
      self.mountedShare = target;
      return { share: target, treeId: tid };
    });
  });
};

SmbClient.prototype._create = function (relPath, opts) {
  var self = this;
  var o = opts || {};
  var smbPath = String(relPath || '')
    .replace(/\//g, '\\')
    .replace(/^\\+|\\+$/g, '');
  var nameBytes = encodeUtf16le(smbPath);
  // StructureSize = 57; fixed part = 56 bytes
  var nameLen = nameBytes.length;
  var bufLen = Math.max(1, nameLen);
  var body = new Uint8Array(56 + bufLen);
  w16le(body, 0, 57);
  body[3] = 0; // RequestedOplockLevel = NONE
  w32le(body, 4, 2); // ImpersonationLevel = Impersonation
  w32le(body, 24, o.desiredAccess || 0x00120089); // FILE_GENERIC_READ
  w32le(body, 28, o.fileAttributes || 0x00000080); // FILE_ATTRIBUTE_NORMAL
  w32le(body, 32, o.shareAccess !== undefined ? o.shareAccess : 0x07); // READ|WRITE|DELETE
  w32le(body, 36, o.createDisposition !== undefined ? o.createDisposition : 1); // FILE_OPEN
  w32le(body, 40, o.createOptions || 0);
  w16le(body, 44, 64 + 56); // NameOffset
  w16le(body, 46, nameLen);
  if (nameLen > 0) body.set(nameBytes, 56);

  return this._sendRecv(CMD_CREATE, body, { treeId: o.treeId }).then(function (resp) {
    self._checkStatus(resp, 'CREATE(' + (smbPath || '.') + ')');
    var b = resp.body;
    return {
      fileId: b.slice(64, 80),
      endOfFile: u64le(b, 48),
      attributes: u32le(b, 56),
      mtime: filetimeToMs(b, 24),
    };
  });
};

SmbClient.prototype._close = function (fileId, treeId) {
  var body = new Uint8Array(24);
  w16le(body, 0, 24);
  body.set(fileId, 8);
  return this._sendRecv(CMD_CLOSE, body, { treeId: treeId }).catch(function () {
    return null;
  });
};

SmbClient.prototype._ioctl = function (fileId, ctlCode, inputData, treeId) {
  var self = this;
  var inp = bytes.of(inputData);
  var body = new Uint8Array(56 + Math.max(1, inp.length));
  w16le(body, 0, 57);
  w32le(body, 4, ctlCode);
  body.set(fileId, 8);
  w32le(body, 24, 64 + 56); // InputOffset
  w32le(body, 28, inp.length); // InputCount
  w32le(body, 32, 0); // MaxInputResponse
  w32le(body, 36, 0); // OutputOffset
  w32le(body, 40, 0); // OutputCount
  w32le(body, 44, 65536); // MaxOutputResponse
  w32le(body, 48, 0x00000001); // SMB2_0_IOCTL_IS_FSCTL
  if (inp.length > 0) body.set(inp, 56);

  return this._sendRecv(CMD_IOCTL, body, { treeId: treeId }).then(function (resp) {
    self._checkStatus(resp, 'IOCTL');
    var outOff = u32le(resp.body, 32);
    var outCount = u32le(resp.body, 36);
    return resp.raw.slice(outOff, outOff + outCount);
  });
};

SmbClient.prototype.listShares = function () {
  var self = this;
  var ipcTid = 0;
  var pipeFid = null;
  return this._treeConnect('IPC$')
    .then(function (tid) {
      ipcTid = tid;
      return self._create('srvsvc', {
        treeId: ipcTid,
        desiredAccess: 0x0012019f, // GENERIC_READ | GENERIC_WRITE
        fileAttributes: 0,
        shareAccess: 0x07,
        createDisposition: 1,
        createOptions: 0x00000040, // FILE_NON_DIRECTORY_FILE
      });
    })
    .then(function (opened) {
      pipeFid = opened.fileId;
      return self._ioctl(pipeFid, FSCTL_PIPE_TRANSCEIVE, buildDceRpcBind(1), ipcTid);
    })
    .then(function () {
      return self._ioctl(pipeFid, FSCTL_PIPE_TRANSCEIVE, buildNetShareEnumAllReq(self.host, 2), ipcTid);
    })
    .then(function (respPdu) {
      return parseNetShareEnumAllResp(respPdu);
    })
    .then(
      function (shares) {
        return (pipeFid ? self._close(pipeFid, ipcTid) : Promise.resolve())
          .then(function () {
            return ipcTid ? self._treeDisconnect(ipcTid) : Promise.resolve();
          })
          .then(function () {
            return shares;
          });
      },
      function (err) {
        return (pipeFid ? self._close(pipeFid, ipcTid) : Promise.resolve())
          .then(function () {
            return ipcTid ? self._treeDisconnect(ipcTid) : Promise.resolve();
          })
          .then(function () {
            throw err;
          });
      }
    );
};

SmbClient.prototype.listDir = function (relPath) {
  var self = this;
  var dirPath = streamUtil.normalizePath(relPath || '/');
  var fid = null;
  var entries = [];
  var pattern = encodeUtf16le('*');

  return this._create(dirPath === '/' ? '' : dirPath, {
    desiredAccess: 0x00100081, // FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES | SYNCHRONIZE
    fileAttributes: 0x10,
    shareAccess: 0x07,
    createDisposition: 1,
    createOptions: 0x00000001, // FILE_DIRECTORY_FILE
  })
    .then(function (opened) {
      fid = opened.fileId;
      var first = true;
      function nextBatch() {
        var body = new Uint8Array(32 + pattern.length);
        w16le(body, 0, 33);
        body[2] = 0x25; // FileIdBothDirectoryInformation
        body[3] = first ? 0x01 : 0x00; // SMB2_RESTART_SCANS on first
        first = false;
        body.set(fid, 8);
        w16le(body, 24, 64 + 32);
        w16le(body, 26, pattern.length);
        w32le(body, 28, Math.min(self.maxTransactSize, 65536));
        body.set(pattern, 32);

        return self._sendRecv(CMD_QUERY_DIRECTORY, body).then(function (resp) {
          if (resp.status === STATUS_NO_MORE_FILES) return entries;
          self._checkStatus(resp, 'QUERY_DIRECTORY');
          var outOff = u16le(resp.body, 2);
          var outLen = u32le(resp.body, 4);
          var buf = resp.raw.subarray(outOff, outOff + outLen);
          var pos = 0;
          while (pos + 104 <= buf.length) {
            var nextOff = u32le(buf, pos);
            var mtime = filetimeToMs(buf, pos + 24);
            var endOfFile = u64le(buf, pos + 40);
            var attrs = u32le(buf, pos + 56);
            var nameLen = u32le(buf, pos + 60);
            var name = decodeUtf16le(buf, pos + 104, nameLen);
            if (name && name !== '.' && name !== '..') {
              var isDir = (attrs & 0x10) !== 0;
              entries.push(
                streamUtil.toEntry({
                  name: name,
                  path: streamUtil.joinPath(dirPath, name),
                  isDir: isDir,
                  size: isDir ? 0 : endOfFile,
                  mtime: mtime,
                })
              );
            }
            if (!nextOff) break;
            pos += nextOff;
          }
          return nextBatch();
        });
      }
      return nextBatch();
    })
    .then(
      function (list) {
        return self._close(fid).then(function () {
          return list;
        });
      },
      function (err) {
        return (fid ? self._close(fid) : Promise.resolve()).then(function () {
          throw err;
        });
      }
    );
};

SmbClient.prototype.statFs = function () {
  var self = this;
  var fid = null;
  return this._create('', {
    desiredAccess: 0x00100080, // FILE_READ_ATTRIBUTES | SYNCHRONIZE
    fileAttributes: 0x10,
    shareAccess: 0x07,
    createDisposition: 1,
    createOptions: 0x00000001,
  })
    .then(function (opened) {
      fid = opened.fileId;
      var body = new Uint8Array(40);
      w16le(body, 0, 41);
      body[2] = 0x02; // SMB2_0_INFO_FILESYSTEM
      body[3] = 0x07; // FileFsFullSizeInformation
      w32le(body, 4, 64); // OutputBufferLength
      body.set(fid, 24);
      return self._sendRecv(CMD_QUERY_INFO, body);
    })
    .then(function (resp) {
      self._checkStatus(resp, 'QUERY_INFO(FS)');
      var outOff = u16le(resp.body, 2);
      var outLen = u32le(resp.body, 4);
      var buf = resp.raw.subarray(outOff, outOff + outLen);
      if (buf.length < 32) return null;
      var totalUnits = u64le(buf, 0);
      var callerAvailUnits = u64le(buf, 8);
      var sectorsPerUnit = u32le(buf, 24);
      var bytesPerSector = u32le(buf, 28);
      var unitSize = sectorsPerUnit * bytesPerSector;
      var total = totalUnits * unitSize;
      var free = callerAvailUnits * unitSize;
      return { total: total, free: free, used: Math.max(0, total - free) };
    })
    .then(
      function (cap) {
        return (fid ? self._close(fid) : Promise.resolve()).then(function () {
          return cap;
        });
      },
      function () {
        return (fid ? self._close(fid) : Promise.resolve()).then(function () {
          return null;
        });
      }
    );
};

SmbClient.prototype.readFile = function (relPath, opts) {
  var self = this;
  var o = opts || {};
  var maxBytes = o.maxBytes || 32 * 1024 * 1024;
  var fid = null;
  var chunks = [];
  var offset = 0;

  return this._create(relPath, {
    desiredAccess: 0x00120089, // FILE_GENERIC_READ
    fileAttributes: 0x80,
    shareAccess: 0x07,
    createDisposition: 1,
    createOptions: 0x00000040, // FILE_NON_DIRECTORY_FILE
  })
    .then(function (opened) {
      fid = opened.fileId;
      var targetLen = Math.min(opened.endOfFile, maxBytes);
      if (targetLen === 0) return new Uint8Array(0);
      function nextChunk() {
        if (offset >= targetLen) return Promise.resolve(bytes.concat.apply(null, chunks));
        var reqLen = Math.min(self.maxReadSize, targetLen - offset);
        var body = new Uint8Array(49);
        w16le(body, 0, 49);
        w32le(body, 4, reqLen);
        w64le(body, 8, offset);
        body.set(fid, 16);
        return self._sendRecv(CMD_READ, body).then(function (resp) {
          if (resp.status === STATUS_END_OF_FILE) {
            return chunks.length ? bytes.concat.apply(null, chunks) : new Uint8Array(0);
          }
          self._checkStatus(resp, 'READ');
          var dataOff = resp.body[2];
          var dataLen = u32le(resp.body, 4);
          if (dataLen === 0) {
            return chunks.length ? bytes.concat.apply(null, chunks) : new Uint8Array(0);
          }
          chunks.push(resp.raw.slice(dataOff, dataOff + dataLen));
          offset += dataLen;
          return nextChunk();
        });
      }
      return nextChunk();
    })
    .then(
      function (data) {
        return self._close(fid).then(function () {
          return data;
        });
      },
      function (err) {
        return (fid ? self._close(fid) : Promise.resolve()).then(function () {
          throw err;
        });
      }
    );
};

SmbClient.prototype.writeFile = function (relPath, data) {
  var self = this;
  var payload = typeof data === 'string' ? bytes.fromText(data) : bytes.of(data);
  var fid = null;
  var offset = 0;

  return this._create(relPath, {
    desiredAccess: 0x00120116, // FILE_GENERIC_WRITE
    fileAttributes: 0x80,
    shareAccess: 0x01,
    createDisposition: 5, // FILE_OVERWRITE_IF
    createOptions: 0x00000040,
  })
    .then(function (opened) {
      fid = opened.fileId;
      function nextChunk() {
        if (offset >= payload.length) return Promise.resolve({ ok: true, bytes: payload.length });
        var slice = payload.subarray(offset, Math.min(offset + self.maxWriteSize, payload.length));
        var body = new Uint8Array(48 + slice.length);
        w16le(body, 0, 49);
        w16le(body, 2, 64 + 48); // DataOffset
        w32le(body, 4, slice.length);
        w64le(body, 8, offset);
        body.set(fid, 16);
        body.set(slice, 48);
        return self._sendRecv(CMD_WRITE, body).then(function (resp) {
          self._checkStatus(resp, 'WRITE');
          var written = u32le(resp.body, 4);
          offset += written || slice.length;
          return nextChunk();
        });
      }
      return nextChunk();
    })
    .then(
      function (res) {
        return self._close(fid).then(function () {
          return res;
        });
      },
      function (err) {
        return (fid ? self._close(fid) : Promise.resolve()).then(function () {
          throw err;
        });
      }
    );
};

SmbClient.prototype.mkdir = function (relPath) {
  var self = this;
  return this._create(relPath, {
    desiredAccess: 0x0012019f,
    fileAttributes: 0x10, // FILE_ATTRIBUTE_DIRECTORY
    shareAccess: 0x07,
    createDisposition: 2, // FILE_CREATE
    createOptions: 0x00000001, // FILE_DIRECTORY_FILE
  }).then(function (opened) {
    return self._close(opened.fileId).then(function () {
      return { ok: true };
    });
  });
};

SmbClient.prototype.rename = function (oldPath, newPath) {
  var self = this;
  var dst = String(newPath || '')
    .replace(/\//g, '\\')
    .replace(/^\\+|\\+$/g, '');
  var dstBytes = encodeUtf16le(dst);
  var fid = null;

  return this._create(oldPath, {
    desiredAccess: 0x00110080, // DELETE | FILE_READ_ATTRIBUTES | SYNCHRONIZE
    fileAttributes: 0,
    shareAccess: 0x07,
    createDisposition: 1,
    createOptions: 0,
  })
    .then(function (opened) {
      fid = opened.fileId;
      // FileRenameInformation (0x0A): ReplaceIfExists(1), Reserved(7), RootDirectory(8), FileNameLength(4), FileName
      var info = new Uint8Array(20 + dstBytes.length);
      info[0] = 1; // ReplaceIfExists
      w32le(info, 16, dstBytes.length);
      info.set(dstBytes, 20);

      var body = new Uint8Array(32 + info.length);
      w16le(body, 0, 33);
      body[2] = 0x01; // SMB2_0_INFO_FILE
      body[3] = 0x0a; // FileRenameInformation
      w32le(body, 4, info.length);
      w16le(body, 8, 64 + 32);
      body.set(fid, 16);
      body.set(info, 32);

      return self._sendRecv(CMD_SET_INFO, body).then(function (resp) {
        self._checkStatus(resp, 'SET_INFO(RENAME)');
        return { ok: true };
      });
    })
    .then(
      function (res) {
        return self._close(fid).then(function () {
          return res;
        });
      },
      function (err) {
        return (fid ? self._close(fid) : Promise.resolve()).then(function () {
          throw err;
        });
      }
    );
};

SmbClient.prototype._deleteOne = function (relPath) {
  var self = this;
  var fid = null;
  return this._create(relPath, {
    desiredAccess: 0x00010000, // DELETE
    fileAttributes: 0,
    shareAccess: 0x07,
    createDisposition: 1,
    createOptions: 0,
  })
    .then(function (opened) {
      fid = opened.fileId;
      var body = new Uint8Array(33);
      w16le(body, 0, 33);
      body[2] = 0x01; // SMB2_0_INFO_FILE
      body[3] = 0x0d; // FileDispositionInformation
      w32le(body, 4, 1);
      w16le(body, 8, 64 + 32);
      body.set(fid, 16);
      body[32] = 1; // DeletePending = true
      return self._sendRecv(CMD_SET_INFO, body).then(function (resp) {
        self._checkStatus(resp, 'SET_INFO(DELETE)');
        return { ok: true };
      });
    })
    .then(
      function (res) {
        return self._close(fid).then(function () {
          return res;
        });
      },
      function (err) {
        return (fid ? self._close(fid) : Promise.resolve()).then(function () {
          throw err;
        });
      }
    );
};

SmbClient.prototype.remove = function (relPath, isDir) {
  var self = this;
  if (!isDir) return this._deleteOne(relPath);
  return this.listDir(relPath).then(function (children) {
    var chain = Promise.resolve();
    for (var i = 0; i < children.length; i++) {
      (function (child) {
        chain = chain.then(function () {
          return self.remove(child.path, child.isDir);
        });
      })(children[i]);
    }
    return chain.then(function () {
      return self._deleteOne(relPath);
    });
  });
};

SmbClient.prototype.close = function () {
  this.connected = false;
  if (this.stream) {
    try {
      var body = new Uint8Array(4);
      w16le(body, 0, 4);
      var hdr = this._buildHeader(CMD_LOGOFF, 0, 1, 0);
      var msg = bytes.concat(hdr, body);
      if (this.requireSigning && this.signingKey) this._signMessage(msg);
      var frame = new Uint8Array(4 + msg.length);
      w32be(frame, 0, msg.length);
      frame.set(msg, 4);
      this.stream.write(frame);
    } catch (_) {}
    this.stream.close();
    this.stream = null;
  }
};

module.exports = {
  SmbClient: SmbClient,
  md4: md4,
  aes128Cmac: aes128Cmac,
  smb3Kdf: smb3Kdf,
  buildNtlmNegotiate: buildNtlmNegotiate,
  extractNtlmChallenge: extractNtlmChallenge,
  buildNtlmAuthenticate: buildNtlmAuthenticate,
  parseNetShareEnumAllResp: parseNetShareEnumAllResp,
  encodeUtf16le: encodeUtf16le,
  decodeUtf16le: decodeUtf16le,
};
