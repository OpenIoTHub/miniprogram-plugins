# gree

[简体中文](README.zh-CN.md)

The LAN protocol for Gree air conditioners: JSON over UDP 7000, with the `pack` field encrypted. Older modules use AES-128-ECB (cipher 1). Newer firmware uses AES-128-GCM (cipher 2, a fixed nonce and additional data, with the authentication tag in the `tag` field). Scanning and binding use the protocol's common key. The device key obtained by binding is used for later status and commands. The protocol and the air-conditioner model are compared with greeclimate 4.3.1, and the entities with Home Assistant's `gree` integration (climate and 5 switches). Comparison only; no code was copied.

Requires `bytes` and `crypto`; entities use `entities` (the plugin copies that itself).

## API

```js
var gree = require('../../utils/libs/protocols/gree/index.js');

var udp = gree.wrap(await link.datagram());        // one channel shared by the scan and every device
var found = await gree.scan(udp, { timeout: 4000 }); // [{ mac, name, brand, model, version, host, port, cipher }]

var device = new gree.GreeDevice({ udp: udp, host: info.host, mac: info.mac, key: saved.key, cipher: saved.cipher });
if (!device.bound()) await device.bind();           // { key, cipher }, stored in link.config.device(id)
var ac = new gree.AirConditioner(device);
var view = gree.attach(store, ac, { deviceId: 'gree-' + info.mac, info: info, interval: 60000 });
store.handle(view.handle);
await view.refresh();
```

Plugin pages usually call `createHub` directly (several devices, binding, saving the key, polling and entity calls are all inside it):

```js
var hub = gree.createHub({
  link: link, store: store, interval: 60000,
  keys: { load: function (mac) { /* config.device(id).get('gree') */ }, save: function (mac, value) { /* … */ } },
  onError: function (error, entry) {}
});
var found = await hub.discover();
await hub.add(found[0]);          // or { host }: a unicast scan first, to learn the MAC
hub.keyOf(mac);                   // the { key, cipher } from this bind; save it in config.device(id) after creating the record
```

| Name | Description |
| --- | --- |
| `createHub(options)` | `link` or `udp`, `store`, `keys`, `interval`, `onError`; takes over `store.handle`. Methods: `discover`, `add`, `keyOf`, `list`, `close`. When a status read with a stored key times out, it binds once more. `discover()` without `address` fails with `unsupported` when the gateway of the link does not report broadcast. |
| `wrap(channel)` | Wraps the channel from `link.datagram()` as `{ send, subscribe, close }`. The same channel is wrapped only once. |
| `scan(udp, { address, timeout, interval, onDevice })` | Broadcasts (default 255.255.255.255) `{"t":"scan"}` and collects the answers, deduplicated by MAC. |
| `parseScanReply(data, host, port)` | One scan answer (`ha.payload` can also decode with it when `match.broadcast` starts). |
| `GreeDevice` | `hello()`, `bind(cipher?)` (cipher 1 first, then cipher 2 on timeout), `status(columns)`, `command({ name: value })`, `bound()`, `close()`. Requests are serial, resent after 2 seconds, with an 8-second timeout. |
| `AirConditioner` | The property model from greeclimate: `update()`, `set()`/`push()`, `hvacMode()`, `targetTemperature()` (including the Fahrenheit conversion), `currentTemperature()` (learning the TemSen offset of 40), fan speed, presets, vertical and horizontal swing, `firmware()`. |
| `attach(store, ac, options)` | Adds the climate and switch entities and carries out calls. Returns `{ refresh, handle, entityIds, close }`. `interval` is the polling interval (60 seconds in HA). |
| `protocol` | Encoding details: `encryptPack`/`decryptPack`, `envelope`/`encode`/`decode`, `parseProperties`, `fahrenheitRecord`/`toUnits`. |

Entities: `climate.gree_<mac>` (hvac modes auto/cool/dry/fan_only/heat/off, target-temperature step 1, 6 fan speeds, presets eco/away/boost/none/sleep, 12 vertical-swing steps, 7 horizontal-swing steps), and `switch.gree_<mac>_{panel_light,quiet,fresh_air,xfan,health_mode}`.

Errors are all `Error`s with `name: 'OihError'`. `code` is `timeout`, `bind`, `not_bound`, `decrypt`, `protocol`, `bad_request`, `unsupported` or `closed`.
