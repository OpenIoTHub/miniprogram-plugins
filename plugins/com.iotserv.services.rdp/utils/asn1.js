'use strict';

// ASN.1 BER / DER codec and X.509 certificate inspector for TLS 1.2, CredSSP, and T.125 MCS.

const cryptoFast = require('./crypto_fast.js');

function readTlv(bytes, offset) {
  let pos = offset | 0;
  if (pos >= bytes.length) throw new Error('ASN.1 unexpected EOF at tag');

  const first = bytes[pos++];
  const tagClass = (first >>> 6) & 0x03;
  const constructed = (first & 0x20) !== 0;
  let tagNumber = first & 0x1f;
  if (tagNumber === 0x1f) {
    tagNumber = 0;
    let count = 0;
    while (pos < bytes.length) {
      const b = bytes[pos++];
      tagNumber = (tagNumber << 7) | (b & 0x7f);
      count++;
      if ((b & 0x80) === 0) break;
      if (count > 4) throw new Error('ASN.1 tag number overflow');
    }
  }
  const tag = pos - offset === 1 ? first : ((first << 8) | bytes[offset + 1]);

  if (pos >= bytes.length) throw new Error('ASN.1 unexpected EOF at length');
  const lenByte = bytes[pos++];
  let length = 0;
  if ((lenByte & 0x80) === 0) {
    length = lenByte;
  } else {
    const numBytes = lenByte & 0x7f;
    if (numBytes === 0 || numBytes > 4) throw new Error('ASN.1 unsupported length octets: ' + numBytes);
    if (pos + numBytes > bytes.length) throw new Error('ASN.1 truncated length');
    for (let i = 0; i < numBytes; i++) {
      length = (length * 256) + bytes[pos++];
    }
  }

  const headerLen = pos - (offset | 0);
  if (pos + length > bytes.length) {
    throw new Error('ASN.1 value exceeds buffer (' + (pos + length) + ' > ' + bytes.length + ')');
  }
  const value = bytes.subarray(pos, pos + length);
  const nextOffset = pos + length;
  return {
    tag,
    firstByte: first,
    tagClass,
    constructed,
    tagNumber,
    headerLen,
    length,
    value,
    raw: bytes.subarray(offset | 0, nextOffset),
    nextOffset,
  };
}

function readChildren(tlv) {
  const out = [];
  let pos = 0;
  const buf = tlv.value;
  while (pos < buf.length) {
    const child = readTlv(buf, pos);
    out.push(child);
    pos = child.nextOffset;
  }
  return out;
}

function decodeInteger(value) {
  let num = 0;
  for (let i = 0; i < value.length; i++) {
    num = (num * 256) + value[i];
  }
  return num;
}

function decodeOid(value) {
  if (!value || value.length === 0) return '';
  const parts = [Math.floor(value[0] / 40), value[0] % 40];
  let acc = 0;
  for (let i = 1; i < value.length; i++) {
    const b = value[i];
    acc = (acc * 128) + (b & 0x7f);
    if ((b & 0x80) === 0) {
      parts.push(acc);
      acc = 0;
    }
  }
  return parts.join('.');
}

function encodeLength(length) {
  const len = length | 0;
  if (len < 0x80) return Uint8Array.of(len);
  if (len <= 0xff) return Uint8Array.of(0x81, len);
  if (len <= 0xffff) return Uint8Array.of(0x82, (len >>> 8) & 0xff, len & 0xff);
  return Uint8Array.of(0x83, (len >>> 16) & 0xff, (len >>> 8) & 0xff, len & 0xff);
}

function encodeTlv(tagByte, content) {
  const body = content || new Uint8Array(0);
  const lenBytes = encodeLength(body.length);
  const out = new Uint8Array(1 + lenBytes.length + body.length);
  out[0] = tagByte & 0xff;
  out.set(lenBytes, 1);
  out.set(body, 1 + lenBytes.length);
  return out;
}

function encodeApplication(appNumber, constructed, content) {
  const body = content || new Uint8Array(0);
  const lenBytes = encodeLength(body.length);
  let tagBytes;
  const flags = 0x40 | (constructed ? 0x20 : 0x00);
  if (appNumber < 31) {
    tagBytes = Uint8Array.of(flags | appNumber);
  } else if (appNumber < 128) {
    tagBytes = Uint8Array.of(flags | 0x1f, appNumber);
  } else {
    tagBytes = Uint8Array.of(flags | 0x1f, 0x80 | ((appNumber >>> 7) & 0x7f), appNumber & 0x7f);
  }
  return cryptoFast.concatBytes([tagBytes, lenBytes, body]);
}

function encodeSeq(items) {
  return encodeTlv(0x30, cryptoFast.concatBytes(items));
}

function encodeOctetString(bytes) {
  return encodeTlv(0x04, bytes);
}

function encodeBoolean(flag) {
  return encodeTlv(0x01, Uint8Array.of(flag ? 0xff : 0x00));
}

function encodeInteger(num) {
  if (num instanceof Uint8Array) {
    let v = num;
    while (v.length > 1 && v[0] === 0 && (v[1] & 0x80) === 0) v = v.subarray(1);
    if (v[0] & 0x80) {
      const padded = new Uint8Array(v.length + 1);
      padded.set(v, 1);
      return encodeTlv(0x02, padded);
    }
    return encodeTlv(0x02, v);
  }
  let n = num | 0;
  if (n === 0) return encodeTlv(0x02, Uint8Array.of(0));
  const bytes = [];
  if (n > 0) {
    while (n > 0) {
      bytes.unshift(n & 0xff);
      n = Math.floor(n / 256);
    }
    if (bytes[0] & 0x80) bytes.unshift(0);
  } else {
    let v = n;
    while (v < -1 || (v === -1 && bytes.length === 0) || (bytes.length > 0 && (bytes[0] & 0x80) === 0)) {
      bytes.unshift(v & 0xff);
      v >>= 8;
      if (v === -1 && (bytes[0] & 0x80) !== 0) break;
    }
  }
  return encodeTlv(0x02, new Uint8Array(bytes));
}

function encodeEnumerated(num) {
  const intTlv = encodeInteger(num);
  intTlv[0] = 0x0a;
  return intTlv;
}

function encodeContextExplicit(tagNum, inner) {
  return encodeTlv(0xa0 | (tagNum & 0x1f), inner);
}

// ------------------------------------------------------------------ X.509 Certificate Parser

function extractCommonName(nameSeqTlv) {
  try {
    const rdns = readChildren(nameSeqTlv);
    for (let i = 0; i < rdns.length; i++) {
      const atvs = readChildren(rdns[i]);
      for (let j = 0; j < atvs.length; j++) {
        const pair = readChildren(atvs[j]);
        if (pair.length >= 2 && pair[0].firstByte === 0x06) {
          if (decodeOid(pair[0].value) === '2.5.4.3') {
            return cryptoFast.utf8Decode(pair[1].value);
          }
        }
      }
    }
  } catch (_) {
    // ignore malformed DN
  }
  return '';
}

/**
 * Extracts CredSSP SubjectPublicKey (raw BIT STRING payload), RSA / EC public key,
 * Common Name, and SHA-256 fingerprint from an X.509 DER certificate.
 */
function parseX509Certificate(certDer) {
  const root = readTlv(certDer, 0);
  const certFields = readChildren(root);
  if (certFields.length < 1) throw new Error('Invalid X.509 certificate');

  const tbs = readChildren(certFields[0]);
  let idx = 0;
  // Optional [0] EXPLICIT Version
  if (tbs[idx] && tbs[idx].tagClass === 2 && tbs[idx].tagNumber === 0) idx++;
  idx++; // serialNumber
  idx++; // signature AlgorithmIdentifier
  const issuerName = tbs[idx++] ? extractCommonName(tbs[idx - 1]) : '';
  idx++; // validity
  const subjectName = tbs[idx++] ? extractCommonName(tbs[idx - 1]) : '';
  const spki = tbs[idx];
  if (!spki) throw new Error('X.509 certificate missing SubjectPublicKeyInfo');

  const spkiChildren = readChildren(spki);
  if (spkiChildren.length < 2) throw new Error('Malformed SubjectPublicKeyInfo');
  const algChildren = readChildren(spkiChildren[0]);
  const keyOid = algChildren.length > 0 && algChildren[0].firstByte === 0x06
    ? decodeOid(algChildren[0].value)
    : '';

  const bitString = spkiChildren[1];
  if (bitString.firstByte !== 0x03 || bitString.value.length < 2) {
    throw new Error('Invalid SubjectPublicKey BIT STRING');
  }
  // Skip first byte (unused bit count, 0x00) -> exact ASN.1 SubjectPublicKey required by MS-CSSP!
  const subjectPublicKey = bitString.value.subarray(1);

  let rsaPublicKey = null;
  if (keyOid === '1.2.840.113549.1.1.1') {
    const rsaSeq = readTlv(subjectPublicKey, 0);
    const rsaParts = readChildren(rsaSeq);
    if (rsaParts.length >= 2) {
      rsaPublicKey = {
        modulus: rsaParts[0].value,
        exponent: rsaParts[1].value,
      };
    }
  }

  return {
    subjectCommonName: subjectName,
    issuerCommonName: issuerName,
    keyOid,
    subjectPublicKey,
    subjectPublicKeyInfoDer: spki.raw,
    rsaPublicKey,
    fingerprintSha256: cryptoFast.toHexColon(cryptoFast.sha256(certDer)),
    raw: certDer,
  };
}

module.exports = {
  readTlv,
  readChildren,
  decodeInteger,
  decodeOid,
  encodeLength,
  encodeTlv,
  encodeApplication,
  encodeSeq,
  encodeOctetString,
  encodeBoolean,
  encodeInteger,
  encodeEnumerated,
  encodeContextExplicit,
  parseX509Certificate,
};
