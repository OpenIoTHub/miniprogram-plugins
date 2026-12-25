'use strict';

// NTLMv2 ([MS-NLMP]) and CredSSP v2-v6 ([MS-CSSP]) authentication for RDP NLA (PROTOCOL_HYBRID).

const cryptoFast = require('./crypto_fast.js');
const asn1 = require('./asn1.js');

const NTLM_SIGNATURE = Uint8Array.from([0x4e, 0x54, 0x4c, 0x4d, 0x53, 0x53, 0x50, 0x00]); // "NTLMSSP\0"

const NTLMSSP_NEGOTIATE_UNICODE = 0x00000001;
const NTLMSSP_REQUEST_TARGET = 0x00000004;
const NTLMSSP_NEGOTIATE_SIGN = 0x00000010;
const NTLMSSP_NEGOTIATE_SEAL = 0x00000020;
const NTLMSSP_NEGOTIATE_NTLM = 0x00000200;
const NTLMSSP_NEGOTIATE_ALWAYS_SIGN = 0x00008000;
const NTLMSSP_NEGOTIATE_EXTENDED_SESSIONSECURITY = 0x00080000;
const NTLMSSP_NEGOTIATE_TARGET_INFO = 0x00800000;
const NTLMSSP_NEGOTIATE_VERSION = 0x02000000;
const NTLMSSP_NEGOTIATE_128 = 0x20000000;
const NTLMSSP_NEGOTIATE_KEY_EXCH = 0x40000000;
const NTLMSSP_NEGOTIATE_56 = 0x80000000;

const DEFAULT_NEGOTIATE_FLAGS = (
  NTLMSSP_NEGOTIATE_UNICODE |
  NTLMSSP_REQUEST_TARGET |
  NTLMSSP_NEGOTIATE_SIGN |
  NTLMSSP_NEGOTIATE_SEAL |
  NTLMSSP_NEGOTIATE_NTLM |
  NTLMSSP_NEGOTIATE_ALWAYS_SIGN |
  NTLMSSP_NEGOTIATE_EXTENDED_SESSIONSECURITY |
  NTLMSSP_NEGOTIATE_VERSION |
  NTLMSSP_NEGOTIATE_128 |
  NTLMSSP_NEGOTIATE_KEY_EXCH |
  NTLMSSP_NEGOTIATE_56
) >>> 0;

// Windows 10.0 Build 17763, NTLM revision 15
const CLIENT_VERSION_BYTES = Uint8Array.from([0x0a, 0x00, 0x63, 0x45, 0x00, 0x00, 0x00, 0x0f]);

const CLIENT_SIGN_MAGIC = cryptoFast.utf8Encode('session key to client-to-server signing key magic constant\0');
const SERVER_SIGN_MAGIC = cryptoFast.utf8Encode('session key to server-to-client signing key magic constant\0');
const CLIENT_SEAL_MAGIC = cryptoFast.utf8Encode('session key to client-to-server sealing key magic constant\0');
const SERVER_SEAL_MAGIC = cryptoFast.utf8Encode('session key to server-to-client sealing key magic constant\0');

const CREDSSP_C2S_MAGIC = cryptoFast.utf8Encode('CredSSP Client-To-Server Binding Hash\0');
const CREDSSP_S2C_MAGIC = cryptoFast.utf8Encode('CredSSP Server-To-Client Binding Hash\0');

const NTSTATUS_MESSAGES = {
  0xc000006d: 'Authentication failed: invalid username or password (STATUS_LOGON_FAILURE).',
  0xc000006a: 'Authentication failed: wrong password (STATUS_WRONG_PASSWORD).',
  0xc0000064: 'Authentication failed: user does not exist (STATUS_NO_SUCH_USER).',
  0xc000006e: 'Logon blocked by account policy, e.g. blank password restriction (STATUS_ACCOUNT_RESTRICTION).',
  0xc000006f: 'Logon outside permitted hours (STATUS_INVALID_LOGON_HOURS).',
  0xc0000071: 'Password has expired (STATUS_PASSWORD_EXPIRED).',
  0xc0000072: 'Account is disabled (STATUS_ACCOUNT_DISABLED).',
  0xc000015b: 'User is not granted Remote Desktop logon right (STATUS_LOGON_TYPE_NOT_GRANTED).',
  0xc0000193: 'Account has expired (STATUS_ACCOUNT_EXPIRED).',
  0xc0000224: 'Password must be changed before first logon (STATUS_PASSWORD_MUST_CHANGE).',
  0xc0000234: 'Account is locked out (STATUS_ACCOUNT_LOCKED_OUT).',
};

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

function parseUserDomain(rawUsername, rawDomain) {
  const userStr = String(rawUsername || '').trim();
  const domStr = String(rawDomain || '').trim();
  const slashIdx = userStr.indexOf('\\');
  if (slashIdx >= 0 && !domStr) {
    return {
      domain: userStr.slice(0, slashIdx),
      username: userStr.slice(slashIdx + 1),
    };
  }
  return { domain: domStr, username: userStr };
}

function currentFiletimeBytes(nowMs) {
  // Windows FILETIME: 100-ns intervals since 1601-01-01 UTC (pure 32-bit math, no BigInt needed)
  const ms = (typeof nowMs === 'number' ? nowMs : Date.now()) + 11644473600000;
  const hi = Math.floor(ms / 4294967296);
  const lo = ms - hi * 4294967296;
  const loProd = lo * 10000;
  const carry = Math.floor(loProd / 4294967296);
  const ftLo = (loProd - carry * 4294967296) >>> 0;
  const ftHi = (hi * 10000 + carry) >>> 0;
  const out = new Uint8Array(8);
  writeU32LE(out, 0, ftLo);
  writeU32LE(out, 4, ftHi);
  return out;
}

/** Unwraps optional GSS-API / SPNEGO token around NTLMSSP. */
function extractNtlmToken(token) {
  if (!token || token.length < 12) throw new Error('NTLM token too short');
  for (let i = 0; i <= token.length - 8; i++) {
    let match = true;
    for (let j = 0; j < 8; j++) {
      if (token[i + j] !== NTLM_SIGNATURE[j]) {
        match = false;
        break;
      }
    }
    if (match) return token.subarray(i);
  }
  throw new Error('NTLMSSP signature not found in token');
}

function buildNegotiateMessage() {
  const msg = new Uint8Array(40);
  msg.set(NTLM_SIGNATURE, 0);
  writeU32LE(msg, 8, 1); // Type 1
  writeU32LE(msg, 12, DEFAULT_NEGOTIATE_FLAGS);
  // DomainNameFields (len=0, max=0, offset=40)
  writeU32LE(msg, 20, 40);
  // WorkstationFields (len=0, max=0, offset=40)
  writeU32LE(msg, 28, 40);
  msg.set(CLIENT_VERSION_BYTES, 32);
  return msg;
}

function parseChallengeMessage(rawToken) {
  const msg = extractNtlmToken(rawToken);
  if (readU32LE(msg, 8) !== 2) {
    throw new Error('Expected NTLM CHALLENGE_MESSAGE (type 2)');
  }
  const targetNameLen = readU16LE(msg, 12);
  const targetNameOff = readU32LE(msg, 16);
  const flags = readU32LE(msg, 20);
  const serverChallenge = msg.slice(24, 32);

  let targetName = new Uint8Array(0);
  if (targetNameLen > 0 && targetNameOff + targetNameLen <= msg.length) {
    targetName = msg.slice(targetNameOff, targetNameOff + targetNameLen);
  }

  let targetInfo = new Uint8Array(0);
  if ((flags & NTLMSSP_NEGOTIATE_TARGET_INFO) && msg.length >= 48) {
    const tiLen = readU16LE(msg, 40);
    const tiOff = readU32LE(msg, 44);
    if (tiLen > 0 && tiOff + tiLen <= msg.length) {
      targetInfo = msg.slice(tiOff, tiOff + tiLen);
    }
  }

  // Parse AvPairs to extract MsvAvTimestamp (AvId = 7) and inject MsvAvFlags (AvId = 6) = 0x00000002 (MIC)
  let serverTimestamp = null;
  const avOut = [];
  let hasFlags = false;
  let pos = 0;
  while (pos + 4 <= targetInfo.length) {
    const avId = readU16LE(targetInfo, pos);
    const avLen = readU16LE(targetInfo, pos + 2);
    pos += 4;
    if (pos + avLen > targetInfo.length) break;
    const val = targetInfo.subarray(pos, pos + avLen);
    pos += avLen;

    if (avId === 0) {
      // MsvAvEOL
      break;
    }
    if (avId === 7 && avLen === 8) {
      serverTimestamp = new Uint8Array(val);
    }
    if (avId === 6 && avLen === 4) {
      hasFlags = true;
      const flagsCopy = new Uint8Array(4);
      writeU32LE(flagsCopy, 0, (readU32LE(val, 0) | 0x00000002) >>> 0);
      const pair = new Uint8Array(8);
      writeU16LE(pair, 0, 6);
      writeU16LE(pair, 2, 4);
      pair.set(flagsCopy, 4);
      avOut.push(pair);
    } else {
      const pair = new Uint8Array(4 + avLen);
      writeU16LE(pair, 0, avId);
      writeU16LE(pair, 2, avLen);
      pair.set(val, 4);
      avOut.push(pair);
    }
  }

  if (!hasFlags) {
    const pair = new Uint8Array(8);
    writeU16LE(pair, 0, 6); // MsvAvFlags
    writeU16LE(pair, 2, 4);
    writeU32LE(pair, 4, 0x00000002); // MIC present
    avOut.push(pair);
  }
  // Terminate with MsvAvEOL
  avOut.push(new Uint8Array(4));

  return {
    rawMessage: msg,
    flags,
    serverChallenge,
    targetName,
    serverTimestamp,
    modifiedTargetInfo: cryptoFast.concatBytes(avOut),
  };
}

function ntowfv2(password, username, domain) {
  const passHash = cryptoFast.md4(cryptoFast.utf16leEncode(password));
  const identity = cryptoFast.utf16leEncode(String(username || '').toUpperCase() + String(domain || ''));
  return cryptoFast.hmac(cryptoFast.md5, passHash, identity);
}

/**
 * Builds NTLMv2 AUTHENTICATE_MESSAGE (Type 3) and returns the NTLM signing/sealing context.
 */
function buildAuthenticateSession(options) {
  const negotiateMsg = options.negotiateMessage;
  const challenge = options.challenge;
  const parsed = parseUserDomain(options.username, options.domain);
  const username = parsed.username;
  const domain = parsed.domain;
  const password = String(options.password || '');
  const workstation = String(options.workstation || 'WORKSTATION');

  const responseKeyNT = ntowfv2(password, username, domain);
  const clientChallenge = options.clientChallenge || cryptoFast.randomBytes(8);
  const timestamp = challenge.serverTimestamp || currentFiletimeBytes();

  // NTLMv2_CLIENT_CHALLENGE ("temp")
  const avBytes = challenge.modifiedTargetInfo;
  const temp = new Uint8Array(28 + avBytes.length + 4);
  temp[0] = 0x01; // RespType
  temp[1] = 0x01; // HiRespType
  // 2..7 reserved 0
  temp.set(timestamp, 8);
  temp.set(clientChallenge, 16);
  // 24..27 reserved 0
  temp.set(avBytes, 28);
  // trailing 4 bytes reserved 0

  const ntProofStr = cryptoFast.hmac(
    cryptoFast.md5,
    responseKeyNT,
    cryptoFast.concatBytes([challenge.serverChallenge, temp]),
  );
  const ntChallengeResponse = cryptoFast.concatBytes([ntProofStr, temp]);

  // Per [MS-NLMP] 3.1.5.1.2: if MsvAvTimestamp was sent by server, LmChallengeResponse MUST be Z(24).
  let lmChallengeResponse;
  if (challenge.serverTimestamp) {
    lmChallengeResponse = new Uint8Array(24);
  } else {
    const lmv2Hash = cryptoFast.hmac(
      cryptoFast.md5,
      responseKeyNT,
      cryptoFast.concatBytes([challenge.serverChallenge, clientChallenge]),
    );
    lmChallengeResponse = cryptoFast.concatBytes([lmv2Hash, clientChallenge]);
  }

  const sessionBaseKey = cryptoFast.hmac(cryptoFast.md5, responseKeyNT, ntProofStr);
  const negFlags = (challenge.flags & DEFAULT_NEGOTIATE_FLAGS) >>> 0;
  const keyExch = (negFlags & NTLMSSP_NEGOTIATE_KEY_EXCH) !== 0;

  let exportedSessionKey;
  let encryptedRandomSessionKey;
  if (keyExch) {
    exportedSessionKey = options.exportedSessionKey || cryptoFast.randomBytes(16);
    encryptedRandomSessionKey = cryptoFast.createRc4(sessionBaseKey).update(exportedSessionKey);
  } else {
    exportedSessionKey = sessionBaseKey;
    encryptedRandomSessionKey = new Uint8Array(0);
  }

  const domainBytes = cryptoFast.utf16leEncode(domain);
  const userBytes = cryptoFast.utf16leEncode(username);
  const wsBytes = cryptoFast.utf16leEncode(workstation);

  // Header: 64-byte base + 8-byte Version + 16-byte MIC = 88 bytes
  const headerLen = 88;
  const payload = cryptoFast.concatBytes([
    domainBytes,
    userBytes,
    wsBytes,
    lmChallengeResponse,
    ntChallengeResponse,
    encryptedRandomSessionKey,
  ]);
  const authMsg = new Uint8Array(headerLen + payload.length);
  authMsg.set(NTLM_SIGNATURE, 0);
  writeU32LE(authMsg, 8, 3); // Type 3

  let cursor = headerLen;
  function putField(fieldOff, data) {
    writeU16LE(authMsg, fieldOff, data.length);
    writeU16LE(authMsg, fieldOff + 2, data.length);
    writeU32LE(authMsg, fieldOff + 4, cursor);
    authMsg.set(data, cursor);
    cursor += data.length;
  }

  // Order of fields in Type 3 header:
  // 12: LmChallengeResponse, 20: NtChallengeResponse, 28: DomainName,
  // 36: UserName, 44: Workstation, 52: EncryptedRandomSessionKey, 60: NegotiateFlags
  const offDomain = headerLen;
  const offUser = offDomain + domainBytes.length;
  const offWs = offUser + userBytes.length;
  const offLm = offWs + wsBytes.length;
  const offNt = offLm + lmChallengeResponse.length;
  const offSessionKey = offNt + ntChallengeResponse.length;

  authMsg.set(payload, headerLen);

  function setHeaderField(fieldOff, dataLen, bufOff) {
    writeU16LE(authMsg, fieldOff, dataLen);
    writeU16LE(authMsg, fieldOff + 2, dataLen);
    writeU32LE(authMsg, fieldOff + 4, bufOff);
  }
  setHeaderField(12, lmChallengeResponse.length, offLm);
  setHeaderField(20, ntChallengeResponse.length, offNt);
  setHeaderField(28, domainBytes.length, offDomain);
  setHeaderField(36, userBytes.length, offUser);
  setHeaderField(44, wsBytes.length, offWs);
  setHeaderField(52, encryptedRandomSessionKey.length, offSessionKey);
  writeU32LE(authMsg, 60, negFlags);
  authMsg.set(CLIENT_VERSION_BYTES, 64);
  // Bytes 72..87 are currently 0 -> compute MIC over Type 1 || Type 2 || Type 3
  const mic = cryptoFast.hmac(
    cryptoFast.md5,
    exportedSessionKey,
    cryptoFast.concatBytes([negotiateMsg, challenge.rawMessage, authMsg]),
  );
  authMsg.set(mic, 72);

  // Derive signing & sealing keys ([MS-NLMP] 3.4.5.2 & 3.4.5.3)
  const clientSignKey = cryptoFast.md5(cryptoFast.concatBytes([exportedSessionKey, CLIENT_SIGN_MAGIC]));
  const serverSignKey = cryptoFast.md5(cryptoFast.concatBytes([exportedSessionKey, SERVER_SIGN_MAGIC]));
  const clientSealKey = cryptoFast.md5(cryptoFast.concatBytes([exportedSessionKey, CLIENT_SEAL_MAGIC]));
  const serverSealKey = cryptoFast.md5(cryptoFast.concatBytes([exportedSessionKey, SERVER_SEAL_MAGIC]));

  const clientRc4 = cryptoFast.createRc4(clientSealKey);
  const serverRc4 = cryptoFast.createRc4(serverSealKey);
  let clientSeq = 0;
  let serverSeq = 0;

  function wrap(plaintextInput) {
    const plain = plaintextInput instanceof Uint8Array ? plaintextInput : new Uint8Array(plaintextInput);
    const sealed = clientRc4.update(plain);
    const seqBytes = new Uint8Array(4);
    writeU32LE(seqBytes, 0, clientSeq);
    let checksum = cryptoFast.hmac(
      cryptoFast.md5,
      clientSignKey,
      cryptoFast.concatBytes([seqBytes, plain]),
    ).slice(0, 8);
    if (keyExch) {
      checksum = clientRc4.updateInPlace(checksum);
    }
    const out = new Uint8Array(16 + sealed.length);
    writeU32LE(out, 0, 1); // Version = 1
    out.set(checksum, 4);
    out.set(seqBytes, 12);
    out.set(sealed, 16);
    clientSeq = (clientSeq + 1) >>> 0;
    return out;
  }

  function unwrap(tokenInput) {
    const token = tokenInput instanceof Uint8Array ? tokenInput : new Uint8Array(tokenInput);
    if (token.length < 16) throw new Error('NTLM sealed token too short');
    if (readU32LE(token, 0) !== 1) throw new Error('Invalid NTLM signature version');
    const sealed = token.subarray(16);
    const plain = serverRc4.update(sealed);
    let gotChecksum = token.slice(4, 12);
    if (keyExch) {
      gotChecksum = serverRc4.updateInPlace(gotChecksum);
    }
    const seqBytes = new Uint8Array(4);
    writeU32LE(seqBytes, 0, serverSeq);
    const expectedChecksum = cryptoFast.hmac(
      cryptoFast.md5,
      serverSignKey,
      cryptoFast.concatBytes([seqBytes, plain]),
    ).subarray(0, 8);
    if (!cryptoFast.constantTimeEqual(gotChecksum, expectedChecksum)) {
      throw new Error('CredSSP NTLM message signature mismatch (wrong credentials or tampered stream)');
    }
    serverSeq = (serverSeq + 1) >>> 0;
    return plain;
  }

  // silence unused helper lint
  void putField;

  return {
    authenticateMessage: authMsg,
    exportedSessionKey,
    wrap,
    unwrap,
  };
}

// ------------------------------------------------------------------ CredSSP ASN.1 Codecs ([MS-CSSP])

function encodeTsRequest(fields) {
  const parts = [];
  parts.push(asn1.encodeContextExplicit(0, asn1.encodeInteger(fields.version)));
  if (fields.negoTokens && fields.negoTokens.length > 0) {
    const items = [];
    for (let i = 0; i < fields.negoTokens.length; i++) {
      const tokenSeq = asn1.encodeSeq([
        asn1.encodeContextExplicit(0, asn1.encodeOctetString(fields.negoTokens[i])),
      ]);
      items.push(tokenSeq);
    }
    parts.push(asn1.encodeContextExplicit(1, asn1.encodeSeq(items)));
  }
  if (fields.authInfo) {
    parts.push(asn1.encodeContextExplicit(2, asn1.encodeOctetString(fields.authInfo)));
  }
  if (fields.pubKeyAuth) {
    parts.push(asn1.encodeContextExplicit(3, asn1.encodeOctetString(fields.pubKeyAuth)));
  }
  if (fields.errorCode !== undefined && fields.errorCode !== null) {
    parts.push(asn1.encodeContextExplicit(4, asn1.encodeInteger(fields.errorCode)));
  }
  if (fields.clientNonce) {
    parts.push(asn1.encodeContextExplicit(5, asn1.encodeOctetString(fields.clientNonce)));
  }
  return asn1.encodeSeq(parts);
}

function decodeTsRequest(bytes) {
  const root = asn1.readTlv(bytes, 0);
  const children = asn1.readChildren(root);
  const out = {
    version: 2,
    negoTokens: [],
    authInfo: null,
    pubKeyAuth: null,
    errorCode: null,
    clientNonce: null,
    nextOffset: root.nextOffset,
  };

  for (let i = 0; i < children.length; i++) {
    const ctx = children[i];
    if (ctx.tagClass !== 2) continue;
    const inner = asn1.readTlv(ctx.value, 0);
    if (ctx.tagNumber === 0) {
      out.version = asn1.decodeInteger(inner.value);
    } else if (ctx.tagNumber === 1) {
      const seqItems = asn1.readChildren(inner);
      for (let j = 0; j < seqItems.length; j++) {
        const fields = asn1.readChildren(seqItems[j]);
        for (let k = 0; k < fields.length; k++) {
          if (fields[k].tagClass === 2 && fields[k].tagNumber === 0) {
            const oct = asn1.readTlv(fields[k].value, 0);
            out.negoTokens.push(oct.value);
          }
        }
      }
    } else if (ctx.tagNumber === 2) {
      out.authInfo = inner.value;
    } else if (ctx.tagNumber === 3) {
      out.pubKeyAuth = inner.value;
    } else if (ctx.tagNumber === 4) {
      out.errorCode = asn1.decodeInteger(inner.value) >>> 0;
    } else if (ctx.tagNumber === 5) {
      out.clientNonce = inner.value;
    }
  }
  return out;
}

function encodeTsCredentials(domain, username, password) {
  const passCreds = asn1.encodeSeq([
    asn1.encodeContextExplicit(0, asn1.encodeOctetString(cryptoFast.utf16leEncode(domain))),
    asn1.encodeContextExplicit(1, asn1.encodeOctetString(cryptoFast.utf16leEncode(username))),
    asn1.encodeContextExplicit(2, asn1.encodeOctetString(cryptoFast.utf16leEncode(password))),
  ]);
  return asn1.encodeSeq([
    asn1.encodeContextExplicit(0, asn1.encodeInteger(1)), // TSPasswordCreds = 1
    asn1.encodeContextExplicit(1, asn1.encodeOctetString(passCreds)),
  ]);
}

function computeCredSspBindingHash(isClientToServer, clientNonce, subjectPublicKey) {
  const magic = isClientToServer ? CREDSSP_C2S_MAGIC : CREDSSP_S2C_MAGIC;
  return cryptoFast.sha256(cryptoFast.concatBytes([magic, clientNonce, subjectPublicKey]));
}

function formatNtStatus(code) {
  const u32 = code >>> 0;
  if (NTSTATUS_MESSAGES[u32]) return NTSTATUS_MESSAGES[u32];
  return 'CredSSP server error 0x' + u32.toString(16).toUpperCase();
}

/**
 * Stateful CredSSP client over an established TLS channel.
 */
function createCredSspClient(options) {
  const subjectPublicKey = options.subjectPublicKey;
  if (!subjectPublicKey || !subjectPublicKey.length) {
    throw new Error('CredSSP requires server TLS certificate SubjectPublicKey');
  }
  const parsedUser = parseUserDomain(options.username, options.domain);
  const username = parsedUser.username;
  const domain = parsedUser.domain;
  const password = String(options.password || '');
  const onSend = options.onSend || function () {};
  const onSuccess = options.onSuccess || function () {};
  const onError = options.onError || function () {};

  let state = 'init';
  let rxBuf = new Uint8Array(0);
  let negotiateMsg = null;
  let ntlmSession = null;
  let negotiatedVersion = 6;
  let clientNonce = null;
  let done = false;

  function fail(msg) {
    if (done) return;
    done = true;
    state = 'failed';
    onError(new Error(msg));
  }

  function peekCompleteDerLen(buf) {
    if (buf.length < 2) return -1;
    if (buf[0] !== 0x30) throw new Error('Invalid CredSSP TSRequest tag 0x' + buf[0].toString(16));
    const b1 = buf[1];
    if ((b1 & 0x80) === 0) {
      const total = 2 + b1;
      return buf.length >= total ? total : -1;
    }
    const numOctets = b1 & 0x7f;
    if (numOctets === 0 || numOctets > 4) throw new Error('Invalid CredSSP ASN.1 length');
    if (buf.length < 2 + numOctets) return -1;
    let len = 0;
    for (let i = 0; i < numOctets; i++) len = (len * 256) + buf[2 + i];
    const total = 2 + numOctets + len;
    return buf.length >= total ? total : -1;
  }

  function start() {
    negotiateMsg = buildNegotiateMessage();
    state = 'wait_challenge';
    onSend(encodeTsRequest({
      version: 6,
      negoTokens: [negotiateMsg],
    }));
  }

  function push(chunkInput) {
    if (done) return;
    const chunk = chunkInput instanceof Uint8Array ? chunkInput : new Uint8Array(chunkInput);
    if (!chunk.length) return;
    rxBuf = rxBuf.length === 0 ? chunk : cryptoFast.concatBytes([rxBuf, chunk]);

    try {
      while (!done) {
        const frameLen = peekCompleteDerLen(rxBuf);
        if (frameLen < 0) break;

        const frame = rxBuf.subarray(0, frameLen);
        rxBuf = rxBuf.slice(frameLen);
        const tsReq = decodeTsRequest(frame);

        if (tsReq.errorCode !== null) {
          fail(formatNtStatus(tsReq.errorCode));
          return;
        }

        if (state === 'wait_challenge') {
          if (!tsReq.negoTokens.length) {
            fail('CredSSP server did not return an NTLM challenge token');
            return;
          }
          negotiatedVersion = Math.min(6, tsReq.version || 2);
          const challenge = parseChallengeMessage(tsReq.negoTokens[0]);
          ntlmSession = buildAuthenticateSession({
            negotiateMessage: negotiateMsg,
            challenge,
            username,
            domain,
            password,
            workstation: options.workstation || 'OPENIOTHUB',
          });

          let pubKeyAuth;
          const outReq = {
            version: negotiatedVersion >= 5 ? 6 : negotiatedVersion,
            negoTokens: [ntlmSession.authenticateMessage],
          };
          if (negotiatedVersion >= 5) {
            clientNonce = cryptoFast.randomBytes(32);
            const c2sHash = computeCredSspBindingHash(true, clientNonce, subjectPublicKey);
            pubKeyAuth = ntlmSession.wrap(c2sHash);
            outReq.clientNonce = clientNonce;
          } else {
            pubKeyAuth = ntlmSession.wrap(subjectPublicKey);
          }
          outReq.pubKeyAuth = pubKeyAuth;
          state = 'wait_pubkey_auth';
          onSend(encodeTsRequest(outReq));
        } else if (state === 'wait_pubkey_auth') {
          if (!tsReq.pubKeyAuth) {
            fail('Account authentication failed (NLA rejected credentials).');
            return;
          }
          const unwrapped = ntlmSession.unwrap(tsReq.pubKeyAuth);
          if (negotiatedVersion >= 5) {
            const expectedS2c = computeCredSspBindingHash(false, clientNonce, subjectPublicKey);
            if (!cryptoFast.constantTimeEqual(unwrapped, expectedS2c)) {
              fail('CredSSP server binding hash mismatch');
              return;
            }
          } else {
            const expectedLegacy = new Uint8Array(subjectPublicKey);
            expectedLegacy[0] = (expectedLegacy[0] + 1) & 0xff;
            if (!cryptoFast.constantTimeEqual(unwrapped, expectedLegacy)) {
              fail('CredSSP legacy public key verification failed');
              return;
            }
          }

          const credsDer = encodeTsCredentials(domain, username, password);
          const authInfo = ntlmSession.wrap(credsDer);
          done = true;
          state = 'established';
          onSend(encodeTsRequest({
            version: negotiatedVersion >= 5 ? 6 : negotiatedVersion,
            authInfo,
          }));
          const leftover = rxBuf;
          rxBuf = new Uint8Array(0);
          onSuccess(leftover);
          return;
        }
      }
    } catch (err) {
      fail(err && err.message ? err.message : String(err));
    }
  }

  return {
    start,
    push,
    get done() { return done && state === 'established'; },
    get version() { return negotiatedVersion; },
  };
}

module.exports = {
  parseUserDomain,
  currentFiletimeBytes,
  buildNegotiateMessage,
  parseChallengeMessage,
  ntowfv2,
  buildAuthenticateSession,
  encodeTsRequest,
  decodeTsRequest,
  encodeTsCredentials,
  computeCredSspBindingHash,
  createCredSspClient,
};
