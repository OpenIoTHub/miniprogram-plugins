# `protocols/esphome`

[简体中文](README.zh-CN.md)

ESPHome's native API on TCP port 6053, written after Home Assistant's
`esphome` integration (commit `64337aea`) and the library it pins,
`aioesphomeapi` 46.30.0. No code of either is copied. Requires `bytes`,
`net`, `crypto` and `entities`.

```js
var link = require('../../utils/link.js').of(oih.context);
var entities = require('../../utils/libs/entities/index.js');
var esphome = require('../../utils/libs/protocols/esphome/index.js');

var store = entities.createStore({ optimistic: true });
var device = new esphome.Device({
  link: link, store: store, deviceId: record.id,
  host: 'kitchen.local', port: 6053,
  psk: 'base64 of 32 bytes',                 // or null for plaintext
  name: 'kitchen',                           // refuse another device at the address
  resolve: function () { /* find it again, e.g. over mDNS: { host, port } */ },
});
device.on('status', function (event) { /* connecting, online, offline, failed + error */ });
device.start().then(function (info) { /* DeviceInfoResponse */ }, function (error) {
  // error.code: requires_encryption, invalid_key, plaintext, bad_name, … (see errors.js)
});
```

## Connections

| | Plaintext | Encrypted (Noise) |
| --- | --- | --- |
| Frame | `0x00`, varint length, varint type, protobuf | `0x01`, u16 length, body; body encrypted as u16 type, u16 length, protobuf |
| Start | Hello at once | ClientHello `01 00 00` and the first handshake message; the device answers ServerHello (protocol 1, its name and MAC) and the handshake (a first byte 0, or an error text) |
| Wrong side | the device answers `0x01`: `requires_encryption` | the device answers `0x00` or closes: `plaintext` |

The handshake is `Noise_NNpsk0_25519_ChaChaPoly_SHA256` with the prologue
`NoiseAPIInit\0\0` (`crypto.noise.esphome(psk)`). It needs secure random
numbers: the connection waits for `crypto.random.ready(link)` first, which
fails with `no_random` when the container has none and the link cannot give
any. "Handshake MAC failure" from the device is `invalid_key`.

After the handshake: `HelloRequest` with API 1.19 and `clientInfo`
"OpenIoTHub". A device with a major version above 2 is refused
(`api_version`). Password authentication (messages 3 and 4) was removed in
ESPHome 2026.1.0 and is not sent. A `PingRequest` goes out every 20 s; with
nothing from the device for 90 s the connection closes with `timeout`. The
device's `PingRequest`, `GetTimeRequest` and `DisconnectRequest` are answered.

`device.js` reads `DeviceInfoRequest` and `ListEntitiesRequest` together,
then sends `SubscribeStatesRequest`. A lost connection is tried again after
1 s, doubling to 60 s, with `resolve()` before each try; an error of
`isFatal()` (wrong key, encryption needed or not, another device, no random
numbers) stops the tries until `retry()`, e.g. after `setKey()`.

## Members

| Member | |
| --- | --- |
| `Device(options)` | `start()`, `stop()`, `retry()`, `setKey(psk)`, `handle(call)`, `owns(entityId)`, `send(name, fields)`, `on('status' \| 'info' \| 'message', fn)`; `status`, `info`, `connection`, `mapper` |
| `Connection(options)` | one connection: `open()`, `send(name, fields)`, `request(name, fields, response)`, `deviceInfo()`, `deviceCapabilities()`, `listEntities()`, `subscribeStates()`, `disconnect()`, `close(error)`, `atLeast(major, minor)`, `on('message' \| 'close', fn)` |
| `Mapper(store, options)` | ESPHome entities in a store: `setDevice(info)`, `setEntities(list, services, api)`, `state(name, message)`, `setAvailable(bool)`, `call(call, send)` |
| `BluetoothProxy(device)` | `features()`, `supported(bit)`, `advertisements(listener)`, `connectionsFree(listener)`; `connect`, `disconnect`, `services`, `read`, `write`, `readDescriptor`, `writeDescriptor`, `notify` reject `unsupported` for now (task C1) |
| `discover(link, { timeout })` | `link.mdns('_esphomelib._tcp')` as `describe()` of each device |
| `describe(found)` | an mDNS answer or a discovered endpoint as `{ name, host, port, mac, friendlyName, version, platform, board, encrypted }`; `encrypted` from the TXT member `api_encryption` |
| `validKey(text)` | whether a key is base64 of 32 bytes |
| `messages` | `BY_ID`, `BY_NAME`, `TYPES`, `ENTITY_KINDS`, `STATE_KINDS`: the protobuf messages of api.proto as `[number, name, type, flags]` |
| `isFatal(error)`, `EspError(code, message)` | errors (errors.js) |

## Entities

As HA's platforms do, with HA's states, attributes, `supported_features`
and services. The entity id is `<platform>.<object_id or slug of the name>`,
with the key in hex after a clash; entities of a sub-device
(`DeviceInfoResponse.devices`) belong to a store device of their own,
`<deviceId>:<sub-device id>`. Entities disabled by default are left out
unless `includeDisabled`. Without a connection the entities are unavailable,
except a status binary sensor, which stays available and turns off.

| ESPHome | Platform | Notes |
| --- | --- | --- |
| binary_sensor, sensor, switch, button, number, select, lock, cover, valve, fan, light, climate, media_player | the same | the colour modes, flags and commands of HA's `light.py`, `climate.py`, `fan.py`, `cover.py`, `media_player.py`; old API versions as HA treats them |
| text_sensor | sensor | text state |
| siren | switch | on and off only, no tones |
| text, date, time, datetime | sensor | read-only text (a password text shows dots; datetime is a timestamp) |
| event | sensor | `device_class: enum`, the last event type |
| update | binary_sensor | `device_class: update`, on when a newer version is there |
| alarm_control_panel, water_heater | sensor | read-only: the alarm state; the current temperature |
| user-defined action without arguments | button | `ExecuteServiceRequest` |
| camera | — | left out |

libs/entities has no platform yet for text, date, time, datetime, event,
update, siren, alarm_control_panel and water_heater; when it has, they move
there.
