// SRP-6a client (RFC 2945, RFC 5054) with HomeKit's parameters by default:
// the 3072-bit group of RFC 5054 appendix A, generator 5, SHA-512 and the
// user name "Pair-Setup". The byte layout follows aiohomekit
// (aiohomekit/crypto/srp.py): A, B and the premaster secret S are padded to
// the length of N, a salt shorter than 16 bytes is padded to 16, and
//
//   k  = H(N | PAD(g))          u  = H(PAD(A) | PAD(B))
//   x  = H(salt | H(I ":" P))   S  = (B - k * g^x) ^ (a + u * x) mod N
//   K  = H(PAD(S))              M1 = H((H(N) xor H(g)) | H(I) | salt | PAD(A) | PAD(B) | K)
//   M2 = H(PAD(A) | M1 | K)
//
// A random private value a is drawn again while A or S would start with a
// zero byte, so accessories that hash the unpadded numbers agree as well.

'use strict';

var util = require('./util.js');
var hash = require('./hash.js');
var random = require('./random.js');
var bignum = require('./bignum.js');

var CryptoError = util.CryptoError;
var toBytes = util.toBytes;

var N_3072 = [
  'FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74',
  '020BBEA63B139B22514A08798E3404DDEF9519B3CD3A431B302B0A6DF25F1437',
  '4FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED',
  'EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF05',
  '98DA48361C55D39A69163FA8FD24CF5F83655D23DCA3AD961C62F356208552BB',
  '9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B',
  'E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF695581718',
  '3995497CEA956AE515D2261898FA051015728E5A8AAAC42DAD33170D04507A33',
  'A85521ABDF1CBA64ECFB850458DBEF0A8AEA71575D060C7DB3970F85A6E1E4C7',
  'ABF5AE8CDB0933D71E8C94E04A25619DCEE3D2261AD2EE6BF12FFA06D98A0864',
  'D87602733EC86A64521F2B18177B200CBBE117577A615D6C770988C0BAD946E2',
  '08E24FA074E5AB3143DB5BFCE0FD108E4B82D120A93AD2CAFFFFFFFFFFFFFFFF',
].join('');

/** The 3072-bit group of RFC 5054 appendix A (the MODP prime of RFC 3526 group 15) with g = 5. */
var GROUP_3072 = { N: util.fromHex(N_3072), g: new Uint8Array([5]) };

var MAX_ATTEMPTS = 32;

function stripZeros(bytes) {
  var i = 0;
  while (i < bytes.length - 1 && bytes[i] === 0) i++;
  return bytes.subarray(i);
}

function generatorBytes(g) {
  if (typeof g === 'number') {
    if (!(g >= 2) || g > 0xffffffff || Math.floor(g) !== g) throw CryptoError('bad_input', 'bad SRP generator');
    var out = [];
    while (g > 0) {
      out.unshift(g % 256);
      g = Math.floor(g / 256);
    }
    return new Uint8Array(out);
  }
  return stripZeros(toBytes(g, 'the SRP generator'));
}

function allZero(bytes) {
  var acc = 0;
  for (var i = 0; i < bytes.length; i++) acc |= bytes[i];
  return acc === 0;
}

/**
 * Runs the client side once the server's salt and public value B are known
 * (HomeKit pair-setup M2). Options:
 *   password  required; for HomeKit the setup code as "XXX-XX-XXX"
 *   salt, B   from the server
 *   username  default "Pair-Setup"
 *   group     {N, g}, default GROUP_3072
 *   hash      a hash of this library or its name, default SHA-512
 *   a         the private value (tests only; normally 32 random bytes)
 *   engine    'bigint' or 'limbs' to force an arithmetic engine (tests, benchmarks)
 * Returns {A, M1, K, premasterSecret, verify(M2)}; verify returns a boolean.
 */
function client(options) {
  options = options || {};
  if (options.password === undefined || options.password === null) {
    throw CryptoError('bad_input', 'the SRP password is missing');
  }
  var H = hash.resolveHash(options.hash || 'sha512');
  var group = options.group || GROUP_3072;
  var N = stripZeros(toBytes(group.N, 'the SRP modulus'));
  var g = generatorBytes(group.g);
  var length = N.length;
  var ring = bignum.modulus(N, options.engine);
  var username = toBytes(options.username === undefined ? 'Pair-Setup' : options.username);
  var password = toBytes(options.password);
  var salt = util.padLeft(toBytes(options.salt, 'the SRP salt'), 16);
  var serverB = stripZeros(toBytes(options.B, 'the SRP server public value'));
  if (serverB.length > length) throw CryptoError('bad_public_key', 'B is longer than N');
  var B = util.padLeft(serverB, length);
  var valueB = ring.fromBytes(B);
  if (ring.isZero(valueB)) throw CryptoError('bad_public_key', 'B mod N is zero');

  var k = H(util.concat(N, util.padLeft(g, length)));
  var x = H(util.concat(salt, H(util.concat(username, ':', password))));
  var valueG = ring.fromBytes(g);
  var base = ring.sub(valueB, ring.mul(ring.fromBytes(k), ring.pow(valueG, x)));

  var fixed = options.a !== undefined ? toBytes(options.a, 'the SRP private value') : null;
  var A;
  var S;
  for (var attempt = 0; ; attempt++) {
    if (attempt >= MAX_ATTEMPTS) throw CryptoError('bad_public_key', 'no usable SRP private value');
    var a = fixed || random.bytes(32);
    A = ring.toBytes(ring.pow(valueG, a));
    if (!fixed && A[0] === 0) continue;
    var u = H(util.concat(A, B));
    if (allZero(u)) {
      if (fixed) throw CryptoError('bad_public_key', 'u is zero');
      continue;
    }
    S = ring.toBytes(ring.pow(base, bignum.add(a, bignum.multiply(u, x))));
    if (!fixed) util.wipe(a);
    if (!fixed && S[0] === 0) continue;
    break;
  }

  var K = H(S);
  var hashN = H(N);
  var hashG = H(g);
  for (var i = 0; i < hashN.length; i++) hashN[i] ^= hashG[i];
  var M1 = H(util.concat(hashN, H(username), salt, A, B, K));
  var M2 = H(util.concat(A, M1, K));
  return {
    A: A,
    M1: M1,
    K: K,
    premasterSecret: S,
    verify: function (serverProof) {
      return util.equal(toBytes(serverProof, 'the SRP server proof'), M2);
    },
  };
}

module.exports = {
  GROUP_3072: GROUP_3072,
  client: client,
};
