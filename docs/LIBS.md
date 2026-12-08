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

## 4. `net`

`libs/net/index.js`; requires `bytes`. HTTP/1.1 and WebSocket clients and
stream readers, written over TCP so they work where the container's own
`wx.request` and `wx.connectSocket` cannot: on other hosts of the gateway's
network (through the link), for `ws://` without TLS, with Digest
authentication and with keep-alive. No TLS.

```js
var oih = require('../../utils/oih.js');
var link = require('../../utils/link.js').of(oih.context);   // sdk/link.js
var net = require('../../utils/libs/net/index.js');

var lan = net.create(link);                                  // or net.create(null)
lan.json({ host: '192.168.1.20', port: 80, path: '/rpc/Shelly.GetStatus' })
  .then(function (status) { /* … */ });
```

### Routes

Every connection goes one of two ways:

- **link**: the link's `tcp` channel (`CONNECT` to the gateway, or the
  phone's network when the launch is `lan`). Any host of that network.
  Needs `"permissions": { "network": ["tcp"] }` and an app with the link.
- **direct**: `wx.createTCPSocket` from the container. Only what the phone
  itself reaches: its own network, and the addresses the app made reachable
  (`oih.endpoint.host` and `port`, `oih.context.ports`).

`route` is `auto` by default: the link when it is available and lists
`tcp`, except for loopback addresses (`127.x.x.x`, `::1`, `localhost`),
which are the app's tunnels and always direct. `link` or `direct` forces one
(`link` fails with `unsupported` on an app without the link and with
`forbidden` when `tcp` is not declared). So the device you were opened for is
`{ host: oih.endpoint.host, port: oih.endpoint.port }` on any app, and the
other hosts of a hub are their own addresses through the link.

### `net.create(link, options)`

`link` is the object of `link.js` (`of(oih.context)`), or `null`. Returns
`{ request, json, webSocket, tcp, route, close, client }` bound to it.

| Option | Default | |
| --- | --- | --- |
| `route` | `auto` | As above. |
| `timeout` | 10000 | Milliseconds for a request (connecting included) and for opening a WebSocket. |
| `keepAlive` | `true` | Keep connections for the next request to the same host and port. |
| `maxSockets` | 2 | Connections per host and port; more requests wait. Small devices (ESP8266) serve few at a time. |
| `idleTimeout` | 4000 | Milliseconds a kept connection waits for the next request. |
| `maxBytes` | 16 MiB | Largest response body. |
| `headers` | `{}` | Sent with every request. |
| `auth` | none | `{ username, password }` for every request. |

Call `close()` in `onUnload`.

### HTTP

```js
lan.request({ host, port, method: 'POST', path: '/settings', form: { name: 'x' } })
  .then(function (response) {
    response.status;            // 200
    response.headers['content-type'];
    response.text();            // or response.json(), response.body (Uint8Array)
  });
```

`request(options)` resolves with a response for **every** status (check
`ok` or `status`); it rejects only when there is no answer.

| Option | |
| --- | --- |
| `host`, `port` | Required host; port 80 by default. |
| `method` | `GET` by default. |
| `path` | `/` by default; may carry a query. |
| `query` | Object, appended urlencoded; arrays repeat the key. |
| `headers` | Object. `Host` is set for you unless given; `Connection`, `Content-Length` and `Transfer-Encoding` are the client's. |
| `body` | A string (UTF-8), bytes, or any other value sent as JSON. |
| `json` | Any value, sent as JSON with `Content-Type: application/json`. |
| `form` | Object, sent as `application/x-www-form-urlencoded`. |
| `auth` | `{ username, password, basic? }`: answers a `401` with Digest (SHA-256 before MD5, `qop=auth` or `auth-int`, `-sess`, `userhash`) or Basic and keeps the challenge for the next requests to the host. `basic: true` sends Basic without waiting for a challenge. |
| `timeout`, `maxBytes`, `keepAlive`, `route` | Per request. |

The response: `status`, `statusText`, `httpVersion`, `ok`, `headers`
(lower-case names, repeated headers joined with `, `), `rawHeaders` (`[[name,
value]]`), `headerValues(name)`, `body`, `text()`, `json()`.

`json(options)` is `request` with `Accept: application/json` that resolves
with the parsed body (`null` when empty) and rejects a status outside 2xx
with the code `http_<status>`; the error has `status` and `response`.

Bodies end by `Content-Length`, `chunked` (trailers are read and dropped) or
the close of the connection. Interim `1xx` answers are skipped. A kept
connection that the server closed before answering is retried once on a new
one. The client does not ask for compression; a compressed body comes back as
it is.

### WebSocket

```js
var socket = lan.webSocket({ host: host, port: 80, path: '/rpc', protocols: ['json'] });
socket.onOpen(function (event) { socket.send(JSON.stringify({ id: 1, method: 'Shelly.GetStatus' })); });
socket.onMessage(function (event) { /* event.data: string, or ArrayBuffer for binary */ });
socket.onError(function (event) { /* { errMsg, code } */ });
socket.onClose(function (event) { /* { code, reason } */ });
socket.close({ code: 1000 });
```

The object has the interface of a wx `SocketTask`, like
`oih.device.webSocket`, and `ping(data)`, `protocol` and `readyState` (0
connecting, 1 open, 2 closing, 3 closed). `send` takes `{ data, success,
fail, complete }` or the data itself: a string goes as a text message, bytes
as binary. Options: `host`, `port` (80), `path` (`/`), `protocols`,
`headers` (such as `Authorization`), `timeout`, `maxMessage` (16 MiB),
`fragmentSize` (split sent messages into frames of this size; 0 sends one
frame), `route`. `net.webSocket(link, options)` is the same without
`create`.

The client checks `Sec-WebSocket-Accept`, answers pings, reassembles
fragments, checks UTF-8 of text, and closes with 1002, 1007 or 1009 when the
server breaks the protocol (with an `onError` first). A handshake answered
with another status fails with the code `http_<status>`; a connection that
drops ends with code 1006.

### Raw TCP

```js
var connection = lan.tcp('192.168.1.30', 55443);   // a Yeelight
var reader = net.framing.lines();
connection.on('connect', function () { connection.write(JSON.stringify(command) + '\r\n'); });
connection.on('data', function (chunk) { reader.push(chunk).forEach(handleLine); });
connection.on('close', function (event) { /* event.error: null, or why */ });
```

`tcp(host, port, { route, timeout })` (or `net.connect(link, host, port,
options)`) returns a connection with `on(event, listener)` (returns a
function that removes the listener) for `connect`, `data` (a `Uint8Array`)
and `close` (`{ error }`, once, also when it never connected),
`write(data)` (queued until connected), `close()`, `opened()` (a promise),
`state` (`connecting`, `open`, `closed`) and `route`.

### Framing

A TCP stream has no message bounds. The readers below take every chunk with
`push(chunk)` and return the messages it completed; the rest waits for the
next chunk. `pending()` and `reset()` are there for reconnects.

| Reader | Messages |
| --- | --- |
| `framing.lines({ separator, text, skipEmpty, maxLength })` | Lines without the line end (a trailing `\r` is removed); strings, or bytes with `text: false`. |
| `framing.delimited(delimiter, { maxLength })` | Bytes up to a delimiter, without it. |
| `framing.lengthPrefixed({ size, littleEndian, offset, adjust, inclusive, payload, maxLength })` | A length field of 1–4 bytes after `offset` header bytes; the total is `offset + size + value + adjust`, or `value + adjust` with `inclusive`. Whole messages, or with `payload` only what follows the field. |
| `framing.varintPrefixed({ offset, maxBytes, payload })` | A varint length after `offset` bytes: MQTT is `{ offset: 1, maxBytes: 4 }`. |
| `framing.custom(measure, { output, maxLength })` | `measure(buffer)` returns the length of the first message, or -1 to wait. |

`maxLength` defaults to 1 MiB (64 KiB for lines); a longer message throws
`too_large`.

### Other members

`net.Client` (the HTTP client class), `net.encodeQuery(object)`,
`net.routeOf(link, host, route)`, `net.isLoopback(host)`, `net.hash`
(`md5`, `sha1`, `sha256` of bytes; for anything else use `libs/crypto`),
`net.auth` (`parseChallenges`, `choose`), `net.NetError`.

### Errors

Every failure is an `Error` named `OihError` with a `code`:

| Code | |
| --- | --- |
| `bad_request` | A wrong argument. |
| `unreachable` | The connection could not be opened. |
| `timeout` | No connection, or no answer, in time. |
| `closed` | The peer closed in the middle of an answer. |
| `protocol` | The answer is not HTTP, or not JSON for `json()`. |
| `too_large` | Beyond `maxBytes` or a reader's `maxLength`. |
| `http_<status>` | From `json()`, and a refused WebSocket handshake. |
| `unsupported`, `forbidden`, `gateway`, … | From the link: no link, `tcp` not declared, the gateway failed. |
