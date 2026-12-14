# libs/crypto

[简体中文](README.zh-CN.md)

A pure JavaScript cryptography library for mini programs, version 1.1.0 (see `lib.json`). CommonJS and ES5 syntax. It does not depend on Node built-in modules or `Buffer`, and it does not use BigInt literals, so it runs in each of Dimina's JavaScript runtimes (JavaScriptCore on iOS, QuickJS and the like on Android, and the desktop runtime).

| File | Contents |
| --- | --- |
| `index.js` | Gathers every module below |
| `util.js` | Byte utilities, `CryptoError` |
| `random.js` | Random numbers |
| `hash.js` | MD5, SHA-1, SHA-256, SHA-512, HMAC, HKDF, PBKDF2 |
| `aes.js` | AES-128/192/256: ECB, CBC, CTR, GCM, CCM |
| `chacha.js` | ChaCha20, Poly1305, ChaCha20-Poly1305 (RFC 8439) |
| `curve25519.js` | X25519, Ed25519 |
| `bignum.js` | Modular arithmetic for SRP (BigInt or limb arrays) |
| `srp.js` | SRP-6a client (HomeKit parameters) |
| `noise.js` | Noise handshake and transport (ESPHome uses `Noise_NNpsk0_25519_ChaChaPoly_SHA256`) |

## Usage

Following the repository's library convention (`docs/ha-migration/README.md` 5.2), copy this whole directory unchanged into the mini program's `utils/libs/crypto/` and `require` it by relative path:

```js
var crypto = require('../../utils/libs/crypto/index.js');
```

When only part of it is needed, `require` a single module directly (for example `hash.js` or `aes.js`); the compiler packs only the files that are used. Dependencies between modules: `hash.js`, `aes.js` and `chacha.js` depend only on `util.js`; `random.js` depends on `chacha.js` and `hash.js`; `curve25519.js` depends on `hash.js` and `random.js`; `srp.js` depends on `bignum.js`; `noise.js` depends on `aes.js`, `chacha.js` and `curve25519.js`.

## Conventions

- Byte-string arguments accept a `Uint8Array`, and also an `ArrayBuffer`, any `ArrayBuffer` view, an array of byte values, or a string (encoded as UTF-8). Every return value is a new `Uint8Array`.
- On failure it throws `CryptoError` (`error.name === 'CryptoError'`). `error.code` is one of:

| `code` | Meaning |
| --- | --- |
| `bad_input` | Wrong argument type or value |
| `bad_length` | Wrong length (key, nonce, IV, output length, and so on) |
| `bad_key` | Wrong key format (for example a PSK that is not 32 bytes) |
| `bad_public_key` | The peer public key cannot be used (an X25519 low-order point, an SRP B of 0, and so on) |
| `bad_padding` | Bad PKCS#7 padding |
| `bad_state` | Calls out of order (the hash has already finished, the handshake round is wrong, the handshake has already failed) |
| `bad_message` | The Noise handshake message is too short |
| `auth` | Noise handshake-message authentication failed (ESPHome: the encryption key is wrong) |
| `no_random` | No random source is available |
| `unsupported` | An unsupported option (for example the runtime has no BigInt but `engine: 'bigint'` was given) |

- AEAD (GCM, CCM, ChaCha20-Poly1305) and Noise transport decryption **return `null`** when authentication fails, and do not throw. The caller must check.

## API

### Random numbers `crypto.random`

Sources, in order: `wx.getRandomValues` (the container's platform random numbers), then `crypto.getRandomValues` (Web Crypto), and last the secure random numbers the app supplies over the link (`GET /v1/random`, see `docs/STANDARD.md` 4.4). If none of them is available it throws `no_random`. It never falls back to `Math.random`.

Both `wx.getRandomValues` and the link can answer only asynchronously, so their bytes seed a ChaCha20 generator. The generator rekeys after every output (fast key erasure) and mixes in a new seed in the background (at most once a second when the seed comes from the link).

Dimina containers on every current platform have no `wx.getRandomValues`, and JavaScriptCore / QuickJS have no Web Crypto, so on a real device the source is the link. Once a mini program has created a link (`require('./link.js').of(oih.context)`; `sdk/link.js` registers its own `random` under the global name `__oihLinkRandom`), `random.ready()` finds it by itself. It can also be passed explicitly: `random.ready(link)` or `random.useLink(link)`. An app too old to have a link still throws `no_random`.

```js
var oih = require('../../utils/oih.js');
var link = require('../../utils/link.js').of(oih.context);
var crypto = require('../../utils/libs/crypto/index.js');
await crypto.random.ready(link);   // after this, bytes(), x25519.keyPair(), SRP and Noise can take random bytes synchronously
```

| Call | Description |
| --- | --- |
| `random.ready(link?)` | A Promise. It resolves when random bytes can be taken synchronously, and rejects when there is no source. **Wait for it once before any feature that needs random numbers (generating a key pair, SRP, a Noise handshake).** When `link` is given, `useLink(link)` runs first |
| `random.bytes(n)` | Synchronously returns n random bytes. Throws `no_random` when the source is not ready yet |
| `random.bytesAsync(n)` | A Promise. Takes n bytes directly from the source (if the platform source fails, it falls back to Web Crypto, then the link) |
| `random.setSource(fn)` | Replaces the source with `fn(n) → Uint8Array` (it must be cryptographically secure). Pass `null` to restore it |
| `random.useLink(link)` | When the platform has no random numbers, use this link: the object `of()` in `link.js` returns (using its `random(n)`), or `fn(n) → Promise<Uint8Array>`. `null` restores the one `link.js` registered. Throws `no_random` when `link.available` is false |
| `crypto.randomBytes(n)` | The same as `random.bytes(n)` |

Version: 1.1.0 adds the link source and `useLink`, and `ready()` accepts an optional `link`. Calls from 1.0.0 are unchanged.

### Byte utilities `crypto.bytes`

`fromHex(text)` (whitespace is ignored), `toHex(bytes)`, `fromBase64(text)` (both the standard and the URL-safe alphabets; characters outside the alphabet are skipped, and it stops at `=`, as lenient as Python's `a2b_base64`), `toBase64(bytes)`, `fromText(string)` (UTF-8), `toText(bytes)`, `concat(a, b, …)` or `concat([a, b, …])`, `equal(a, b)` (the time depends only on the length), `wipe(bytes)`.

### Hashes `crypto.md5`, `sha1`, `sha256`, `sha512`

```js
crypto.sha256(data)                                   // Uint8Array(32)
crypto.sha512.create().update(a).update(b).digest()   // incremental; the object can be clone()d
crypto.sha256.blockSize, .outputSize, .algorithm      // 64, 32, 'sha256'
```

Wherever a `hash` argument is accepted, you can pass one of the functions above, or a name: `'md5'`, `'sha1'`, `'sha256'`, `'SHA-512'`, and so on.

| Call | Description |
| --- | --- |
| `hmac(hash, key, data)` | HMAC (RFC 2104). `hmac.create(hash, key)` returns an object with `update()`, `digest()` and `clone()` |
| `hkdf(hash, ikm, salt, info, length)` | HKDF (RFC 5869). An empty `salt` means all zeros. Also `hkdf.extract(hash, salt, ikm)` and `hkdf.expand(hash, prk, info, length)` |
| `pbkdf2(hash, password, salt, iterations, length)` | PBKDF2 (RFC 8018) |

A HomeKit key-derivation example: `crypto.hkdf('sha512', srpK, 'Pair-Setup-Encrypt-Salt', 'Pair-Setup-Encrypt-Info', 32)`.

### AES `crypto.aes`

`key` is 16, 24 or 32 bytes. You can also pass the result of `aes.create(key)` so the key is not expanded again.

| Call | Description |
| --- | --- |
| `aes.create(key)` | The expanded key: `encryptBlock(in, inOff, out, outOff)`, `decryptBlock(…)` |
| `aes.ecb.encrypt(key, data, options)` / `decrypt` | PKCS#7 padding by default. With `{padding: false}` the data must be a multiple of 16 (a protocol that needs zero-padding pads with zeros itself) |
| `aes.cbc.encrypt(key, iv, data, options)` / `decrypt` | The same, with a 16-byte `iv` |
| `aes.ctr(key, counterBlock, data)` | The 16-byte initial counter block increments as a 128-bit big-endian integer. Encryption and decryption are the same operation |
| `aes.gcm.encrypt(key, iv, plaintext, aad, tagLength)` | Returns ciphertext ‖ tag. `tagLength` is 4–16, default 16. `iv` may be any non-zero length (12 bytes is the fastest) |
| `aes.gcm.decrypt(key, iv, sealed, aad, tagLength)` | The input is ciphertext ‖ tag. Returns `null` when authentication fails |
| `aes.ccm.encrypt(key, nonce, plaintext, aad, tagLength)` / `decrypt` | The nonce is 7–13 bytes. `tagLength` is an even number from 4 to 16, default 16. The format is the same as GCM |

ECB/CBC decryption throws `bad_padding` when the padding is wrong.

### ChaCha20 and Poly1305

| Call | Description |
| --- | --- |
| `chacha20(key, nonce, data, counter)` | XOR with the keystream. `key` is 32 bytes. `nonce` is 12 bytes (an 8-byte nonce is prefixed with 4 zero bytes, which matches the original ChaCha20 while the counter is below 2^32). `counter` defaults to 0 |
| `poly1305(oneTimeKey, message)` | A 16-byte tag |
| `chacha20poly1305.encrypt(key, nonce, plaintext, aad)` | RFC 8439 AEAD. Returns the ciphertext ‖ a 16-byte tag |
| `chacha20poly1305.decrypt(key, nonce, sealed, aad)` | Returns `null` when authentication fails |

A HomeKit nonce is 4 zero bytes plus 8 bytes, for example `'PS-Msg05'`. The 8-byte `crypto.bytes.fromText('PS-Msg05')` can be passed directly.

### X25519 and Ed25519

| Call | Description |
| --- | --- |
| `x25519.keyPair(secret?)` | `{secretKey, publicKey}`. Generated at random when `secret` is omitted |
| `x25519.publicKey(secret)` | A 32-byte public key |
| `x25519.sharedKey(secret, peerPublic)` | The shared secret. Throws `bad_public_key` when the result is all zeros (the peer is a low-order point) |
| `x25519.scalarMult(scalar, u)` | The X25519 function of RFC 7748 itself, with no checks |
| `ed25519.keyPair(seed?)` | `{secretKey, publicKey}`. `secretKey` is a 32-byte seed (the same private-key bytes as aiohomekit / `cryptography`) |
| `ed25519.publicKey(seed)` | A 32-byte public key |
| `ed25519.sign(seed, message)` | A 64-byte signature. A 64-byte "seed ‖ public key" is also accepted, but the public key is always recomputed from the seed |
| `ed25519.verify(publicKey, message, signature)` | A boolean. A signature whose S is not less than the group order is invalid as well (RFC 8032) |

### SRP-6a client `crypto.srp`

The default parameters are HomeKit's: the 3072-bit group from RFC 5054 Appendix A (the prime of group 15 in RFC 3526), g = 5, SHA-512, and the username `Pair-Setup`. The byte layout follows aiohomekit (`aiohomekit/crypto/srp.py`):

```
k  = H(N | PAD(g))           u  = H(PAD(A) | PAD(B))
x  = H(salt | H(I ":" P))    S  = (B - k·g^x)^(a + u·x) mod N
K  = H(PAD(S))               M1 = H((H(N) xor H(g)) | H(I) | salt | PAD(A) | PAD(B) | K)
M2 = H(PAD(A) | M1 | K)
```

PAD zero-pads to the length of N (384 bytes). A salt shorter than 16 bytes is padded with zeros on the left to 16 bytes. The random private value a is 32 bytes. When A or S starts with a zero byte it is drawn again, so an accessory that counts the value without a leading zero still matches.

```js
var client = crypto.srp.client({
  password: '031-45-154',    // HomeKit setup code, hyphens included
  salt: tlv.salt,            // the salt from pair-setup M2
  B: tlv.publicKey,          // B from pair-setup M2 (a leading zero may be missing)
});
// M3 sends client.A (384 bytes) and client.M1 (64 bytes)
if (!client.verify(tlv.proof)) { /* M2 in M4 does not match: the setup code is wrong */ }
var sessionKey = client.K;   // 64 bytes; derive further with HKDF-SHA-512
```

Other options of `srp.client(options)`: `username`, `group: {N, g}` (`g` may be a number), `hash`, `a` (for tests only), `engine` (`'bigint'` or `'limbs'`, forcing one arithmetic implementation, for tests and benchmarks). Returns `{A, M1, K, premasterSecret, verify(M2)}`. `srp.GROUP_3072` is `{N, g}`. Throws `bad_public_key` when B is 0, a multiple of N, or longer than N.

### Noise `crypto.noise`

Implements revision 34 of the Noise Protocol Framework: the four patterns NN, NNpsk0, NNpsk2 and XX. DH is fixed to 25519, the cipher is ChaChaPoly or AESGCM, and the hash is SHA256 or SHA512.

The ESPHome native API (compared with aioesphomeapi's `_frame_helper/noise.py`):

```js
var hs = crypto.noise.esphome(apiEncryptionKey);   // a 32-byte key, base64-encoded
// 1. Send a ClientHello frame 01 00 00, then a handshake frame: 01, length high, length low, 00 ‖ hs.writeMessage()
// 2. Receive the ServerHello frame (the first byte 0x01 is the chosen protocol, then a NUL-terminated name and the MAC)
// 3. Receive the handshake frame: if the first byte is not 0, the rest is an error string; if it is 0, hs.readMessage(frame.slice(1))
//    A wrong key makes readMessage throw a CryptoError whose code is 'auth'
var session = hs.split();                          // {send, receive}
var sealed = session.send.encrypt(typeLenPayload); // 2-byte type ‖ 2-byte length ‖ data, with an empty AD
var plain = session.receive.decrypt(frameBody);    // returns null when authentication fails
```

| Call | Description |
| --- | --- |
| `noise.handshake(options)` | A general-purpose handshake. Options: `pattern` (default `'NNpsk0'`), `initiator` (default `true`), `prologue`, `psk` (32 bytes, or its base64), `staticKey` (for XX), `ephemeral` (for tests only), `cipher`, `hash` |
| `noise.esphome(psk)` | The ESPHome initiator: NNpsk0, prologue `"NoiseAPIInit\0\0"` |
| `hs.writeMessage(payload?)` | The next handshake message |
| `hs.readMessage(message)` | Reads the peer's handshake message and returns the payload inside it. Authentication failure throws `auth`, a message that is too short throws `bad_message`, and the handshake cannot continue after that |
| `hs.finished`, `hs.handshakeHash`, `hs.protocolName`, `hs.remoteStaticKey()` | State |
| `hs.split()` | After the handshake, returns `{send, receive}`. Each call returns the same pair, so a nonce is not reused |
| `cipherState.encrypt(plaintext, ad?)` / `decrypt(ciphertext, ad?)` | Transport encryption and decryption. On an authentication failure `decrypt` returns `null` and does not advance the nonce. The `nonce` property is the count already used |
| `noise.decodePsk(text)` | base64 → 32 bytes. Throws `bad_key` when the length is wrong |
| `noise.ESPHOME_PROLOGUE` | The bytes of `"NoiseAPIInit\0\0"` |

### Modular arithmetic `crypto.bignum`

Used inside SRP, and also exported for protocols that need modular exponentiation: `bignum.hasBigInt`; `bignum.modulus(N, engine?)` returns an object with `fromBytes`, `toBytes`, `mul`, `sub`, `pow(base, exponentBytes)`, `isZero` and `one` (numbers are an internal representation and can be used only together with the same object); `bignum.multiply(a, b)` and `bignum.add(a, b)` are ordinary multiplication and addition of byte strings. The `limbs` implementation requires N to be odd.

## Provenance and licence

- `curve25519.js` is ported from TweetNaCl-js 0.14.5 (Dmitry Chestnykh, Devi Mandiri; from the TweetNaCl 20140427 of Bernstein, van Gastel, Janssen, Lange, Schwabe and Smetsers), **public domain**. Changes: the carry in `modL` uses `Math.floor` (the same as later versions of TweetNaCl-js, so a large intermediate does not cross 32 bits), verification rejects a signature whose S is not less than the group order, and a private key is always a 32-byte seed.
- The Poly1305 in `chacha.js` uses the ten 13-bit limb layout of poly1305-donna-16 from TweetNaCl-js (public domain). The code is rewritten in this repository's style.
- The rest of the code is written in this repository, under the same licence as the repository (MIT). Constants are taken from the standards: the SHA constants (FIPS 180-4), the AES S-box computed at load time from the definition in FIPS 197, the MD5 table (RFC 1321), and the SRP 3072-bit prime (RFC 5054 Appendix A / RFC 3526).
- Interoperability references (their behaviour was only read; no code was copied): aiohomekit's `aiohomekit/crypto/srp.py` (Apache-2.0), and aioesphomeapi's `aioesphomeapi/_frame_helper/noise.py` and `noise_encryption.py` (MIT).
- Test vectors: RFC 1321, 3174, 2202, 4231, 5869, 6070, 3610, 5054, 7748, 8032, 8439, FIPS 197, NIST SP 800-38A/38C, the NIST CAVP GCM vectors (taken from the tests of the Go standard library `crypto/cipher`), and cacophony's Noise vectors. See `tests/crypto-*.test.mjs`.

## Performance notes

- **SRP-3072**: one client computation is about three 3072-bit modular exponentiations, with exponents of 256 bits, 512 bits and about 1300 bits, about 2300 modular multiplications of 3072 bits in all. When `BigInt()` exists, native big integers are used (both QuickJS and JavaScriptCore have them). Without it, Montgomery multiplication on 26-bit limbs is used: about 28,000 floating-point multiply-adds per modular multiplication, about 65 million in all, which can take several seconds on an interpreted engine. The computation is synchronous. Before calling it, show "pairing" in the UI and yield a frame with `setTimeout`.
- **X25519 / Ed25519**: one X25519 is about 3,000 field multiplications (256 floating-point multiply-adds each). One Ed25519 signature or verification each contains two scalar multiplications, about ten thousand. With a JIT this is milliseconds; interpreted, it is about tens to hundreds of milliseconds.
- **AES** is implemented with lookup tables, and **GHASH for GCM** is computed bit by bit (128 rounds per 16 bytes). That suits the small messages of LAN device protocols, and is not meant for bulk data. Neither the tables nor the bit-by-bit implementation is constant-time, and they do not defend against an attacker who can measure time in the same process. A mini-program runtime has no such co-resident, which is acceptable.
- Random numbers: `await crypto.random.ready()` before taking them synchronously. Dimina containers on every current platform still do not implement `wx.getRandomValues`. On a real device the seed comes from the link (one HTTP request over the local loopback), so this has to happen after a link has been created, or the link has to be passed to `ready(link)`.
