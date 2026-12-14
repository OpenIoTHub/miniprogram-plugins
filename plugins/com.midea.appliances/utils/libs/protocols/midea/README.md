# midea

[简体中文](README.zh-CN.md)

The LAN protocol for Midea appliances. Discovery broadcasts a fixed 72-byte message to UDP 6445 and 20086. The device answers with a 5a5a message (protocol 2), or with the same content wrapped in an 8370 frame (protocol 3). After decryption this carries the TCP port, serial number, model, Wi-Fi name (including the appliance type) and MAC. Control uses TCP 6444: each message is a 5a5a packet (a 40-byte header, an AA frame encrypted with AES-128-ECB, and an md5 signature). Protocol 3 first handshakes with a token and a key, then wraps every packet in a further 8370 frame (AES-256-CBC, with a SHA-256 signature). Compared with midea-local 15.4.0 and Home Assistant's `midea` integration; comparison only, no code was copied.

The token / key for protocol 3 can only be obtained from the Midea cloud. This library does not log in to the cloud; the user fills them in (for example from midea-local's command-line tool, or from another tool).

Requires `bytes`, `crypto` and `net`; entities use `entities` (the plugin copies that itself).

Supported appliances: air conditioners (0xAC) and dehumidifiers (0xA1). `discover()` lists other types as well (`supported: false`).

## API

```js
var midea = require('../../utils/libs/protocols/midea/index.js');

var hub = midea.createHub({
  link: link, store: store, interval: 30000,
  credentials: {   // protocol 3's { token, key }, stored in link.config.device(id)
    load: function (deviceId) { /* … */ }, save: function (deviceId, value) { /* … */ }
  },
  onError: function (error, entry) {}
});
var found = await hub.discover();      // [{ deviceId, protocol, host, port, type, model, sn, ssid, mac, subtype, supported }]
try {
  await hub.add(found[0]);
} catch (error) {
  if (error.code === 'needs_token') await hub.add({ ...found[0], token: '…128 hex digits…', key: '…64 hex digits…' });
}
```

| Name | Description |
| --- | --- |
| `createHub(options)` | `link` (or `connect` + `udp`), `store`, `credentials`, `interval`, `onError`; takes over `store.handle`. Methods: `discover`, `identify(host)`, `add`, `secretOf`, `list`, `close`. `discover()` without `address` fails with `unsupported` when the gateway of the link does not report broadcast. |
| `scan(udp, { address, timeout, interval, onDevice })` | Broadcasts the discovery message to both ports, and deduplicates by device id. |
| `parseDiscovery(data, host)` | One discovery answer (`ha.payload` can decode with it when `match.broadcast` starts). |
| `MideaDevice` | One TCP connection: `open()` (the protocol 3 handshake), `request(frame, accept, timeout)`, `onFrame`, `queryAppliance()`, `close()`. A 10-second heartbeat; after a disconnect the next request reconnects. |
| `protocol` | `packet`, `splitPackets`, `frameOf`, `Session3` (the 8370 codec and the handshake), `frame`/`parseFrame` (AA frames), `applianceBody`, `crc8`. |
| `ac`, `dehumidifier` | The query and set message bodies, state parsing, the model (`update`, `set`) and `attach(store, model, options)`. |

Entities: the air conditioner `climate.midea_<id>` (modes off/auto/cool/dry/heat/fan_only, 16–30 °C in steps of 0.5, fan speeds silent/low/medium/high/full/auto, swing off/vertical/horizontal/both, presets none/comfort/eco/boost/sleep/away), an outdoor-temperature sensor, and switches for the beep and the anion. The dehumidifier: switches for power, child lock, anion, swing and the beep, selects for mode and fan speed, target humidity (35–85 %), humidity and temperature sensors, and a tank-full binary sensor (HA uses a humidifier entity; the entity library has no such platform).

Errors are all `Error`s with `name: 'OihError'`. `code` is `timeout`, `auth`, `needs_token`, `protocol`, `unsupported`, `closed`, `not_found` or `bad_request`.
