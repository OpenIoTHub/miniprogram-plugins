# Shared libraries

`libs/` holds code that many mini programs need: bytes and encodings, HTTP
and WebSocket over the link, the entity model and its components. A mini
program does not load a library from anywhere: it carries a copy, the same
way it carries [`sdk/oih.js`](../sdk/oih.js), so every package stays
self-contained and only holds the libraries it uses.

| Library | Version | What |
| --- | --- | --- |
| [`bytes`](#3-bytes) | 1.0.0 | UTF-8, hex, base64, big- and little-endian numbers, varints, a reader and a writer |
| [`net`](#4-net) | 1.0.0 | HTTP/1.1 and WebSocket clients over the link or the container's TCP socket; stream framing. Requires `bytes` |
| `crypto` | | Hashes, ciphers, X25519/Ed25519, SRP, Noise; documented in `libs/crypto/README.md` |
| `protocols/<name>` | | One protocol family each (`esphome`, `hap`, `miio`, `mqtt`, …) |

## 1. Using a library

A library is a directory, `libs/<name>/` (a protocol family:
`libs/protocols/<name>/`). Copy the **whole directory, unchanged** to
`utils/libs/<name>/` (`utils/libs/protocols/<name>/`) of your mini program,
together with the libraries it requires:

```
node tools/lib/libs.mjs add plugins/<id> net          # copies libs/net and libs/bytes
node tools/lib/libs.mjs update plugins/<id>           # copies the current version of what it has
node tools/lib/libs.mjs list                          # the libraries and their versions
```

These commands only write into the directory you name. Then require the
files by their relative path:

```js
// pages/index/index.js
var net = require('../../utils/libs/net/index.js');
var bytes = require('../../utils/libs/bytes/bytes.js');
```

The validator (`npm run validate`) checks for every mini program:

- every directory under `utils/libs/` (and `utils/libs/protocols/`) is a
  library of this repository; files right under `utils/libs/` are refused,
  and your own files belong elsewhere;
- the copy has exactly the files of the library, each byte for byte the
  same; a copy with another `version` in `lib.json` is reported once, as
  "copy the whole directory again";
- the libraries listed in the library's `requires` are copied too.

A mini program without `utils/libs/` is not affected. `npm run validate --
libs/<name>` checks one library itself.

When a library changes, run `update` for your mini program and raise its
version: the package changed.

## 2. Writing a library

`lib.json`:

| Member | |
| --- | --- |
| `name` | The name of the directory: lower-case letters, digits and `-`. |
| `version` | `major.minor.patch`, each part 0 to 999. Raise it with every change; raise `major` when existing callers must change. |
| `description` | What it is, 1 to 500 characters. |
| `requires` | Optional: names of other libraries it requires (`["bytes"]`, `["protocols/mqtt"]`). They are copied next to it, so require them as `../bytes/bytes.js` (from `libs/protocols/<name>/`: `../../bytes/bytes.js`). |

Code:

- CommonJS (`module.exports`, `require` with a relative path that names the
  `.js` file). Only files of the library and of the libraries in
  `requires`.
- ES5 syntax, like `sdk/oih.js`: `var`, `function`, no arrow functions,
  classes, `let`/`const`, template strings, destructuring, spread or
  trailing commas in calls. No BigInt literals (`1n`); call `BigInt()` when
  it exists and keep a fallback (see `libs/crypto`). Promises are fine.
- No Node.js modules and no `Buffer`. Binary data is `Uint8Array`; what goes
  to a wx socket is an `ArrayBuffer` (`bytes.toArrayBuffer`).
- Errors are `Error`s named `OihError` with a `code`, as the SDK's.
- Do not write a literal `require('…')` in a comment: the MCP bundler
  follows every one it finds.
- No file named `oih.js` or `i18n.js` (the validator compares those with
  `sdk/`). File names follow the package rules (STANDARD.md 3.1).
- Tests go to `tests/libs-<name>-*.test.mjs` (protocol families:
  `tests/<name>-*.test.mjs`). `requireLibrary('net/index.js', { wx })` of
  `tools/lib/libs.mjs` loads a module the way a mini program does, with a
  fake `wx`.

Ownership: `libs/` is reviewed by the maintainers. Each protocol family
belongs to the task or contributor that writes it. Anyone may add files under
`libs/entities/` (a new component, a helper); changing an existing file of a
shared library goes through its maintainers.

## 3. `bytes`

`libs/bytes/bytes.js`. Everything takes bytes as a `Uint8Array` (most
functions also accept what `of` accepts) and returns `Uint8Array`.

| Function | |
| --- | --- |
| `of(data)` | Bytes of a string (UTF-8), `ArrayBuffer`, typed array, `DataView` or array of numbers. A `Uint8Array` comes back as it is. |
| `toArrayBuffer(bytes)` | An `ArrayBuffer` of exactly these bytes, for `socket.write` and `udp.send`. |
| `concat(a, b, …)`, `concat([a, b])` | One `Uint8Array`. |
| `equal(a, b)`, `indexOf(haystack, needle, from)` | |
| `random(count)` | From `crypto.getRandomValues` when present, else `Math.random`. For nonces and masks; keys come from `libs/crypto`. |
| `fromText(text)` | UTF-8. |
| `toText(bytes)` | The text, or `null` when the bytes are not valid UTF-8. |
| `decodeText(bytes)` | The text; invalid bytes become U+FFFD. |
| `describe(bytes)` | Printable text as text, anything else as spaced hex (for logs). |
| `toHex(bytes, separator?)` | Lower case, no separator by default. |
| `fromHex(text)` | Accepts `"0a1b"`, `"0a 1b"`, `"0a:1b"`, `"0x0a,0x1b"`; `null` when not hex. |
| `toBase64(bytes)`, `toBase64Url(bytes)` | RFC 4648 with padding; base64url without. |
| `fromBase64(text)` | Either alphabet, padding optional, white space ignored; `null` when invalid. |
| `getUint8/Int8/Uint16/Int16/Uint24/Uint32/Int32/Uint64/Int64/Float32/Float64(bytes, offset, littleEndian?)` | Big-endian unless `littleEndian`. 64-bit values are Numbers and throw `range` beyond 2^53 − 1. Reading past the end throws `short`. |
| `setUint8/Uint16/Int16/Uint24/Uint32/Int32/Uint64/Float32/Float64(bytes, offset, value, littleEndian?)` | |
| `encodeVarint(n)`, `decodeVarint(bytes, offset, maxLength?)` | Unsigned LEB128 (protobuf, MQTT remaining length). `decodeVarint` returns `{ value, length }`, or `null` when the bytes end first. |
| `zigzagEncode(n)`, `zigzagDecode(n)` | Protobuf `sint`. |
| `new Reader(bytes, littleEndian?)` | `u8 i8 u16 i16 u24 u32 i32 u64 i64 f32 f64 varint`, `read(n)` (a view), `text(n)`, `skip(n)`, `rest()`, `remaining()`, `eof()`, `offset`. |
| `new Writer(littleEndian?)` | The same numbers as methods that return the writer, `write(bytes)`, `text(string)`, `finish()` → `Uint8Array`. |

```js
var w = new bytes.Writer().u8(0x01).u16(512).varint(300).text('hi');
var r = new bytes.Reader(w.finish());
r.u8(); r.u16(); r.varint(); r.text(2);
```
