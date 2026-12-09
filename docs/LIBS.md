# Shared libraries

`libs/` holds code that many mini programs need: bytes and encodings, HTTP
and WebSocket over the link, the entity model and its components. A mini
program does not load a library from anywhere: it carries a copy, the same
way it carries [`sdk/oih.js`](../sdk/oih.js), so every package stays
self-contained and only holds the libraries it uses.

| Library | Version | What |
| --- | --- | --- |
| [`bytes`](#3-bytes) | 1.0.0 | UTF-8, hex, base64, big- and little-endian numbers, varints, a reader and a writer |
| [`net`](#4-net) | 1.2.0 | HTTP/1.1 and WebSocket clients over the link or the container's TCP socket; stream framing. Requires `bytes` |
| [`entities`](#5-entities) | 1.0.0 | Entities after Home Assistant's platforms, a store, one WXML component per platform and an entity list |
| [`records`](#6-records) | 1.0.0 | Device records: find a device's record on the launch's route, save it without adding it twice, values per record |
| [`cloud`](#7-cloud) | 1.0.0 | Vendor clouds: HTTPS JSON over the link with TLS verified by the app, OAuth 2.0 with PKCE in the system browser, token refresh, signing helpers, accounts. Requires `net`, `bytes`, `crypto` |
| `crypto` | | Hashes, ciphers, X25519/Ed25519, SRP, Noise; documented in `libs/crypto/` |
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
- Tests go to `tests/libs-<name>*.test.mjs` (protocol families:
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
authentication and with keep-alive. `tls` on `request`, `json`, `tcp` and
`webSocket` (the same value as `link.tcp`) makes the app the TLS client, so
HTTPS and `wss` go through the link; the container itself has no TLS. A
request with `tls` and no `port` uses 443, and its `Host` header leaves that
port out. An app without `link.supports('tls')` fails the connection with
`unsupported` before anything is sent.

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

## 5. `entities`

`libs/entities/index.js`. The device model of Home Assistant, so a protocol
written after an HA integration maps one to one: **entities** of the HA
platforms with HA's state values, attribute names and `supported_features`
bits, grouped by **device**, changed through HA's **services**. A protocol
library produces entities and carries out calls; it never touches the page.
The components show and control the entities.

```
protocol library ──add / update──▶ store ──attach──▶ page.data.groups ──▶ <entity-list>
       ▲                             │                                       │
       └──────── handler(call) ◀── store.call ◀── handleCall ◀── bindcall ───┘
```

The field names, states and bits follow
`homeassistant/components/<platform>/` of HA (`const.py` and `entity.py`,
commit `64337aea`); `libs/entities/domains.js` lists them with the services.

### The entity

What a protocol library passes to `store.add()`:

| Member | |
| --- | --- |
| `entityId` | Unique in the mini program, 1 to 255 characters without spaces. Write `<domain>.<object>` as HA does (`light.kitchen`, `sensor.kitchen_temperature`); `entities.slug(text)` makes an object part. |
| `domain` | The platform: `switch`, `light`, `sensor`, `binary_sensor`, `climate`, `cover`, `lock`, `fan`, `vacuum`, `valve`, `button`, `select`, `number`, `media_player`. May be left out when `entityId` starts with it. |
| `name` | A string or `{ en, zh, … }`. Without it the components show the object part of the id. |
| `deviceId` | The device it belongs to (`store.setDevice`); entities without one are listed last. |
| `state` | HA's state (below); `null` for unknown. `true` and `false` become `on` and `off` for switch, light, fan and binary_sensor; a numeric string becomes a number for number. |
| `attributes` | HA's attribute names (below), including `supported_features`, `device_class`, `unit_of_measurement`. |
| `available` | `false` when the device cannot be reached (HA's `unavailable`). Default `true`. |

The store adds `updatedAt` (ms). An entity is replaced, never changed in
place: keep ids, push changes with `store.update`.

| Platform | `state` | Attributes the components read | `supported_features` |
| --- | --- | --- | --- |
| `switch` | `on`, `off` | `device_class` | — |
| `light` | `on`, `off` | `supported_color_modes` (`onoff`, `brightness`, `color_temp`, `hs`, `xy`, `rgb`, `rgbw`, `rgbww`, `white`), `color_mode`, `brightness` (0–255), `color_temp_kelvin`, `min_color_temp_kelvin`, `max_color_temp_kelvin`, `hs_color` ([0–360, 0–100]), `rgb_color`, `xy_color`, `effect_list`, `effect` | `EFFECT` 4, `FLASH` 8, `TRANSITION` 32 |
| `sensor` | a number or a text | `device_class`, `state_class`, `unit_of_measurement`, `suggested_display_precision`, `options` (for `enum`); `timestamp` states are ISO texts | — |
| `binary_sensor` | `on`, `off` | `device_class` (`door`, `motion`, `moisture`, `connectivity`, … decide the words) | — |
| `climate` | the HVAC mode: `off`, `heat`, `cool`, `heat_cool`, `auto`, `dry`, `fan_only` | `hvac_modes`, `hvac_action`, `current_temperature`, `temperature`, `target_temp_low`, `target_temp_high`, `target_temp_step`, `min_temp`, `max_temp`, `temperature_unit` (`°C` default, or `°F`; HA keeps this in the system settings), `current_humidity`, `humidity`, `min_humidity`, `max_humidity`, `fan_modes`/`fan_mode`, `preset_modes`/`preset_mode`, `swing_modes`/`swing_mode`, `swing_horizontal_modes`/`swing_horizontal_mode` | `TARGET_TEMPERATURE` 1, `TARGET_TEMPERATURE_RANGE` 2, `TARGET_HUMIDITY` 4, `FAN_MODE` 8, `PRESET_MODE` 16, `SWING_MODE` 32, `TURN_OFF` 128, `TURN_ON` 256, `SWING_HORIZONTAL_MODE` 512 |
| `cover` | `open`, `closed`, `opening`, `closing` | `current_position`, `current_tilt_position` (0–100), `device_class` | `OPEN` 1, `CLOSE` 2, `SET_POSITION` 4, `STOP` 8, `OPEN_TILT` 16, `CLOSE_TILT` 32, `STOP_TILT` 64, `SET_TILT_POSITION` 128 |
| `lock` | `locked`, `unlocked`, `locking`, `unlocking`, `jammed`, `open`, `opening` | `code_format` (asks for a code), `changed_by` | `OPEN` 1 |
| `fan` | `on`, `off` | `percentage`, `percentage_step`, `oscillating`, `direction` (`forward`, `reverse`), `preset_modes`, `preset_mode` | `SET_SPEED` 1, `OSCILLATE` 2, `DIRECTION` 4, `PRESET_MODE` 8, `TURN_OFF` 16, `TURN_ON` 32 |
| `vacuum` | `cleaning`, `docked`, `idle`, `paused`, `returning`, `error` | `fan_speed_list`, `fan_speed`, `battery_level` | `PAUSE` 4, `STOP` 8, `RETURN_HOME` 16, `FAN_SPEED` 32, `SEND_COMMAND` 256, `LOCATE` 512, `CLEAN_SPOT` 1024, `START` 8192 |
| `valve` | `open`, `closed`, `opening`, `closing` | `current_position`, `device_class` | `OPEN` 1, `CLOSE` 2, `SET_POSITION` 4, `STOP` 8 |
| `button` | the time of the last press (ISO text) or `null` | `device_class` | — |
| `select` | the current option | `options` | — |
| `number` | a number | `min` (0), `max` (100), `step` (1), `mode` (`auto`, `box`, `slider`), `unit_of_measurement` | — |
| `media_player` | `off`, `on`, `idle`, `playing`, `paused`, `buffering` | `volume_level` (0–1), `is_volume_muted`, `media_title`, `media_artist`, `media_album_name`, `app_name`, `source_list`/`source`, `sound_mode_list`/`sound_mode`, `shuffle`, `repeat` (`off`, `all`, `one`) | `PAUSE` 1, `SEEK` 2, `VOLUME_SET` 4, `VOLUME_MUTE` 8, `PREVIOUS_TRACK` 16, `NEXT_TRACK` 32, `TURN_ON` 128, `TURN_OFF` 256, `PLAY_MEDIA` 512, `VOLUME_STEP` 1024, `SELECT_SOURCE` 2048, `STOP` 4096, `CLEAR_PLAYLIST` 8192, `PLAY` 16384, `SHUFFLE_SET` 32768, `SELECT_SOUND_MODE` 65536, `REPEAT_SET` 262144 |

`entities.FEATURES.<platform>.<NAME>` has the bits:
`supported_features: FEATURES.cover.OPEN | FEATURES.cover.CLOSE | FEATURES.cover.SET_POSITION`.
The components only offer what the bits (and, for lights, the colour modes)
say; a call the bits do not allow is refused before it reaches you.

### Devices

`store.setDevice({ deviceId, name, manufacturer?, model?, swVersion?, room? })`.
`name` and `room` are strings or `{ en, zh, … }`. The entity list shows one
card per device in the order they were set, with `room · manufacturer model`
under the name.

### The store

```js
var entities = require('../../utils/libs/entities/index.js');
var store = entities.createStore({ optimistic: true });

store.setDevice({ deviceId: 'abc', name: 'Kitchen', manufacturer: 'Acme', model: 'K1' });
store.add({ entityId: 'light.kitchen', deviceId: 'abc', name: { en: 'Ceiling', zh: '吸顶灯' },
  state: 'on', attributes: { supported_color_modes: ['color_temp'], color_mode: 'color_temp',
  brightness: 200, color_temp_kelvin: 3000 } });

// The protocol library pushes what the device reports:
store.update({ entityId: 'light.kitchen', state: 'off' });
store.update({ entityId: 'light.kitchen', attributes: { brightness: 80 } });
store.setAvailable(false, 'abc');                 // the device stopped answering

// … and carries out what the user does:
store.handle(function (call) {
  // call: { entityId, domain, service, data, entity }; return a value or a Promise
  if (call.service === 'turn_on') return device.send({ on: true, level: call.data.brightness });
});
```

| Member | |
| --- | --- |
| `createStore({ optimistic })` | `optimistic: true` shows the expected outcome of a call at once (a switch turns on before the device confirms) and takes it back if the call fails, unless the device pushed something newer. Recommended with the components: a refused call then puts the control back. |
| `setDevice(device)`, `removeDevice(deviceId)`, `device(id)`, `listDevices()` | Devices; removing one removes its entities. |
| `add(entity)` | Adds or replaces; returns the entity as kept. |
| `update({ entityId, state?, attributes?, available?, name? })` | Merges: `state` replaces when the member is present, attributes merge member by member and `undefined` removes one. An unknown `entityId` with a domain is added. Returns whether anything changed; only real changes are announced. |
| `setAvailable(available, deviceId?)` | All entities of a device (or all). |
| `remove(entityId)`, `get(entityId)`, `list({ domain?, deviceId? })`, `groups()` | `groups()` is `[{ device, entities }]`. |
| `subscribe(listener)` | `listener({ type, entityId?, entity?, deviceId? })` with `type` `add`, `replace`, `update`, `remove`, `device`, `device_removed`. Returns the unsubscribe function. |
| `handle(handler)` | The one function that carries out calls. A mini program with several protocols dispatches on `call.domain` or `call.entity.deviceId`. |
| `call(entityId, service, data, { optimistic? })` | What the components do. Rejects with `not_found`, `unavailable`, `unsupported` (no such service, or `supported_features` lacks it), `bad_request` (a field that is not the service's, a wrong value, a missing required field), or the handler's error. |

### Services

The services and their fields are HA's; `data` reaches the handler checked.
A field naming an option (`effect`, `fan_mode`, `option`, `source`, …) must
be one of the list the entity has in its attributes, when it has one.

| Platform | Services (`fields`; needed bits) |
| --- | --- |
| `switch` | `turn_on`, `turn_off`, `toggle` |
| `light` | `turn_on` / `toggle` (`brightness` 0–255, `brightness_pct`, `color_temp_kelvin`, `hs_color`, `rgb_color`, `rgbw_color`, `rgbww_color`, `xy_color`, `white`, `effect`, `transition` s, `flash` `short`/`long`), `turn_off` (`transition`, `flash`) |
| `climate` | `set_hvac_mode` (`hvac_mode`), `set_temperature` (`temperature`, or `target_temp_low` with `target_temp_high`, optional `hvac_mode`; 1 or 2), `set_humidity` (`humidity`; 4), `set_fan_mode` (8), `set_preset_mode` (16), `set_swing_mode` (32), `set_swing_horizontal_mode` (512), `turn_on` (256), `turn_off` (128), `toggle` |
| `cover` | `open_cover` (1), `close_cover` (2), `stop_cover` (8), `toggle`, `set_cover_position` (`position`; 4), `open_cover_tilt` (16), `close_cover_tilt` (32), `stop_cover_tilt` (64), `toggle_cover_tilt`, `set_cover_tilt_position` (`tilt_position`; 128) |
| `lock` | `lock`, `unlock`, `open` (1); all take `code` |
| `fan` | `turn_on` (`percentage`, `preset_mode`; 32), `turn_off` (16), `toggle`, `set_percentage` (1), `increase_speed` / `decrease_speed` (`percentage_step`; 1), `oscillate` (`oscillating`; 2), `set_direction` (`direction`; 4), `set_preset_mode` (8) |
| `vacuum` | `start` (8192), `pause` (4), `stop` (8), `return_to_base` (16), `clean_spot` (1024), `locate` (512), `set_fan_speed` (`fan_speed`; 32), `send_command` (`command`, `params`; 256) |
| `valve` | `open_valve` (1), `close_valve` (2), `stop_valve` (8), `toggle`, `set_valve_position` (`position`; 4) |
| `button` | `press` |
| `select` | `select_option` (`option`), `select_first`, `select_last`, `select_next` / `select_previous` (`cycle`) |
| `number` | `set_value` (`value`) |
| `media_player` | `turn_on` (128), `turn_off` (256), `toggle`, `volume_up` / `volume_down`, `volume_set` (`volume_level` 0–1; 4), `volume_mute` (`is_volume_muted`; 8), `media_play` (16384), `media_pause` (1), `media_play_pause`, `media_stop` (4096), `media_next_track` (32), `media_previous_track` (16), `media_seek` (`seek_position`; 2), `select_source` (`source`; 2048), `select_sound_mode` (`sound_mode`; 65536), `shuffle_set` (`shuffle`; 32768), `repeat_set` (`repeat`; 262144), `play_media` (`media_content_id`, `media_content_type`; 512), `clear_playlist` (8192) |

### The page

```json
// pages/index/index.json
{ "usingComponents": { "entity-list": "../../utils/libs/entities/components/entity-list/entity-list" } }
```

```html
<view class="page" style="{{style}}">
  <entity-list groups="{{groups}}" locale="{{locale}}" bindcall="onEntityCall"></entity-list>
</view>
```

```js
onLoad() {
  this.store = entities.createStore({ optimistic: true });
  this.view = entities.attach(this, this.store, { locale: oih.locale });
  this.setData({ style: oih.themeStyle(), locale: oih.locale });
  // … start the protocol library with this.store
},
onUnload() { this.view.detach(); },
onEntityCall(event) {
  entities.handleCall(this.store, event).catch(function (error) { oih.ui.toast(error.message, { error: true }); });
},
```

`attach(page, store, { field, locale, delay })` keeps `page.data[field]`
(`groups` by default) equal to `[{ key, title, subtitle, entities }]`; it
gathers changes for `delay` ms (16) and sends one `setData`, with only the
changed entities when the layout is the same. It returns `{ detach(),
refresh(), setLocale(locale) }`. Without devices the list has one group
without a title.

### Components

All under `libs/entities/components/`; use the list, or single components
in your own layout:

| Component | Path (from the library) | For |
| --- | --- | --- |
| `entity-list` | `components/entity-list/entity-list` | `groups`, `locale`, `empty` (text when there are no entities) |
| one per platform | `components/<name>/<name>` with `<name>` one of `switch`, `light`, `sensor`, `binary-sensor`, `climate`, `cover`, `lock`, `fan`, `vacuum`, `valve`, `button`, `select`, `number`, `media-player` | `entity`, `locale` |

Every platform component has two properties: `entity` (an entity as the store
keeps it) and `locale` (`oih.locale`). It triggers one event, `call`, with
`detail: { entityId, service, data }`; entity-list passes it on. What each
shows:

| Component | Shows and offers |
| --- | --- |
| `switch` | name, state, a switch |
| `light` | a switch; brightness when a colour mode is not `onoff`; colour temperature for `color_temp`; hue and saturation for `hs`, `xy`, `rgb`, `rgbw`, `rgbww`; the effect list; a swatch |
| `sensor` | the value (with `suggested_display_precision`, a time for `timestamp`) and the unit |
| `binary-sensor` | the state in the words of its `device_class` |
| `climate` | the HVAC mode and action, the current temperature and humidity, the target (or the low and high targets) with − and +, the HVAC modes, fan, preset and swing pickers, the target humidity, a power switch |
| `cover` | open, stop, close; position and tilt sliders and tilt buttons as the bits allow |
| `lock` | lock or unlock, open, a code field when `code_format` is set |
| `fan` | a switch, speed, oscillation, direction, presets |
| `vacuum` | the activity and battery, start, pause, stop, return home, clean spot, locate, the suction picker |
| `valve` | open, stop, close, position |
| `button` | press, the last press |
| `select` | a picker of `options` |
| `number` | a slider, or a field and Set for `mode: box` (and `auto` with more than 256 steps) |
| `media-player` | power, title and artist, previous, play/pause, stop, next, volume and mute, source and sound mode, shuffle and repeat |

The components use the `--oih-*` colours of `oih.themeStyle()` (put it on the
page's outer view) with fallbacks, and the texts of `libs/entities/texts.js`
in English and Chinese.

### Other members

`entities.viewOf(entity, locale)` is the object a component renders (for
tests and your own components), `entities.checkCall(entity, service, data)`
and `entities.predict(...)` are what `store.call` uses, `entities.localize(texts,
locale)`, `entities.slug(text)`, `entities.colors` (`hsToRgb`, `rgbToHs`,
`kelvinToRgb`), `entities.register(domain, platform)` (below),
`entities.DOMAINS`, `entities.EntityError`.

### Adding to the library

Anyone may add a file under `libs/entities/` — a component for a platform
that is not here, a helper — without changing the existing ones; raise the
minor version in `lib.json`. A new platform registers itself from its own
file with `entities.register(domain, { features, states, services, view })`
(the shape of `domains.js`; a field check is `function (value, name, entity)`
returning a problem or `null`), so the store accepts and checks its entities.
Its component follows the others:
`Component(require('../../component.js').define({ … }))` after requiring
that file, the properties `entity` and `locale`, the `call` event. The entity
list does not know it; show it on its own or in a list of your own. A change
to an existing file goes through the maintainers of `libs/`.

## 6. `records`

`libs/records/records.js`. The device records of a mini program
(`link.devices`, STANDARD.md 4.4) for the step after a device is set up
(paired, logged in, its address entered): save it once, find it again on
the next launch, keep its credentials with it. A record belongs to one
route, so only records added through the gateway of this launch (or on the
cloud route when this launch is) are candidates; the same address behind
another gateway is another device.

| Function | |
| --- | --- |
| `find(link, hints, keys)` | The record of a device, or `null`: the record this launch was opened from (`link.device`), else the first record on this route whose hints have the same values for every member of a key. `keys` is one list of members (`['mac']`) or several tried in order (`[['id'], ['host', 'port']]`: a stable id first, the address while the id is not known). Values compare as trimmed lower-case text; a member that is undefined, null or `''` never matches. |
| `remember(link, { name, room?, hints, keys })` | Saves the device: refreshes the record `find` returns, or adds one. Resolves with `{ record, added }`. `name` is cut to 64 characters. |
| `refresh(link, record, hints)` | Writes `hints` over the record's when that changes something; undefined, null and `''` keep the old value. The name and the room stay as the user left them. Resolves with the record. |
| `deviceValue(link, record, name, legacy?)` | The value `name` of `link.config.device(record.id)`, or `null`. With `legacy` (`{ key, matches(value) }`) a record without the value takes the one an older version kept for the whole account under `key`, when `matches` says it is this device's, and keeps a copy. The account value stays for older versions on the user's other phones. |
| `sameRoute(link, record)`, `sameDevice(record, hints, key)`, `nameOf(name)` | The pieces of the above. |

```js
var records = require('../../utils/libs/records/records.js');

// After pairing: one record per bridge, the key with the record.
records
  .remember(link, { name: bridge.name, hints: { mdnsType: '_hue._tcp', id: bridge.id, host: host, port: 443 }, keys: [['id'], ['host']] })
  .then(function (saved) {
    return link.config.device(saved.record.id).set('key', key);
  });
```

## 7. `cloud`

`libs/cloud/index.js`, with `net`, `bytes` and `crypto` copied next to it
(`node tools/lib/libs.mjs add <dir> cloud`). For mini programs of a
vendor's cloud (HOME_ASSISTANT_MIGRATION.md 13.5–13.7): they declare
`setup: ["cloud"]` and `requires.host` `link-cloud` and `link-tls` (and
`link-authorize` for OAuth 2.0), and are opened on the cloud route, where
the link's `tcp` reaches the internet.

### Requests

`cloud.client(link, options)` is a client for one vendor. Requests go over
the link's `tcp` channel with `tls: 'verify'`: the app makes the TLS
connection and checks the vendor's certificate against the system's roots,
and the library sends plain HTTP/1.1 (libs/net) on it. On an app without
`link-tls` (or without a link) they go through `wx.request`; with neither,
they reject with `unsupported`. `route()` says which: `link`, `wx`,
`custom` or `null`.

| Option | |
| --- | --- |
| `timeout` | Milliseconds per request, default 15000. |
| `headers` | Sent with every request. |
| `transport` | `function(request) → Promise<{ status, headers, body }>` instead of the link and `wx.request`, for tests. `request` is `{ method, url, host, port, path, headers, body, timeout }`. |

`client.request(options)` resolves with `{ status, ok, headers, body }`
(lower-case header names, the body as a `Uint8Array`, `text()` and
`json()`) for every status. `client.json(options)` resolves with the JSON
body and rejects outside 2xx with the code `http_<status>`, carrying
`status` and `body` (the JSON answer or its text). Options: `url` (https
only), `method`, `query`, `headers`, one of `json`, `form` or `body`,
`timeout`. `Accept: application/json` is sent unless given. Errors are
those of `net` (`OihError` with a code: `unreachable`, `timeout`,
`tls_certificate`, …).

### OAuth 2.0

The authorization code flow with PKCE (RFC 7636) in the system browser
(RFC 8252), through `link.authorize`. The user creates an application in
the vendor's developer console and enters its client id and secret in the
mini program; no mini program ships one. Register the redirect
`http://127.0.0.1:<port>/<path>` where the vendor allows it: the app then
listens for the browser. Otherwise register any address and let the user
paste where the browser lands; always offer the paste.

| Member | |
| --- | --- |
| `oauth2.login(link, client, options)` | Opens the sign-in page and resolves with a login: `url` (show it, so it can be opened by hand), `listening`, `wait()` (resolves with the token when the browser comes back, or `null` when the sign-in expired or was cancelled), `paste(address)` (finishes with the pasted address; rejects with `bad_state` or `bad_request` and may be called again), `cancel()`. Options: `authorizeUrl`, `tokenUrl`, `clientId`, `clientSecret`, `auth` (`body`, the default, or `basic`), `redirect`, `scope` (string or array), `extra` (more query members), `timeout`. Rejects with `unsupported` on an app without `link-authorize`. |
| `new oauth2.Session(client, options)` | A signed-in account: `request(options)` and `json(options)` as the client's, with `Authorization: Bearer`; refreshes `margin` (default 60000) ms before the token expires, concurrent callers sharing one refresh, and once more after a 401. `save(token)` is called after every refresh to write the token back (its error lands in `saveError`; the new token is used anyway). Options: those of `login` for the token endpoint, `token`, `save`, `margin`. |
| `oauth2.exchange(client, options)`, `oauth2.refresh(client, options)` | The token requests on their own. A token is the vendor's answer with `expires_at` (ms since 1970, or `null`) in place of `expires_in`; a refresh without a new refresh token keeps the old one. `invalid_grant`, `invalid_client` and `unauthorized_client` reject with `login_required`: ask the user to sign in again. |
| `oauth2.pkce(link?)`, `oauth2.challengeOf(verifier)`, `oauth2.newState(link?)`, `oauth2.authorizeUrl(options)`, `oauth2.parseRedirect(address, state)`, `oauth2.isLoopbackRedirect(address)` | The pieces of `login`. `parseRedirect` takes the whole address or its query, and throws `denied` when the user or the vendor refused. |

### Signing and accounts

| Member | |
| --- | --- |
| `sign.hmacSha256(key, message)`, `sign.hmacSha256Hex`, `sign.hmacSha256Base64`, `sign.sha256`, `sign.sha256Hex`, `sign.md5Hex` | Strings are UTF-8; hex is lower case. |
| `sign.randomBytes(n, link?)`, `sign.uuid(link?)` | Secure random values (the container's generator, or the link's); promises. |
| `account.read(link, label)`, `write`, `update` (merges one level), `remove`, `list(link)` | The account in the plugin configuration: `account` for the label `''`, `account.<label>` (1 to 32 letters, digits, `_` or `-`) for more accounts. `list` resolves with `[{ label, value }]`. |

Keep secrets (keys, client secret, tokens) in the account, and the cloud's
id of a device in its record's hints with the account's label:
`records.remember(link, { name, hints: { account: label, id: cloudId }, keys: [['account', 'id']] })`.

```js
var cloud = require('../../utils/libs/cloud/index.js');
var client = cloud.client(link);

cloud.account.read(link, '').then(function (stored) {
  var session = new cloud.oauth2.Session(client, {
    tokenUrl: 'https://vendor.example/oauth2/token',
    clientId: stored.clientId,
    clientSecret: stored.clientSecret,
    token: stored.token,
    save: function (token) {
      return cloud.account.update(link, '', { token: token });
    },
  });
  return session.json({ url: 'https://vendor.example/api/devices' });
});
```

## 8. The example

[`examples/com.example.demo-entities`](../examples/com.example.demo-entities)
controls the simulated device of this repository (`npm run demo-device`, or
`npm run dev -- examples/com.example.demo-entities --demo`) with `net` and
`entities`. `utils/demo.js` is written the way a protocol library is: it
declares a device and its entities (a light with brightness, an uptime
sensor, a connectivity binary sensor, a refresh button), reads the status
over HTTP, follows the device's WebSocket, maps both to `store.update`, and
carries out `turn_on`, `turn_off`, `toggle` and `press` in its handler. The
page is the entity list.
