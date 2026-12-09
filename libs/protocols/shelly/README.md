# `protocols/shelly`

Shelly devices of every generation, written after Home Assistant's `shelly`
integration (commit `64337aea`) and the library it pins, `aioshelly` 14.8.0.
No code of either is copied. Requires `net` and `bytes`.

```js
var net = require('../../utils/libs/net/index.js');
var entities = require('../../utils/libs/entities/index.js');
var shelly = require('../../utils/libs/protocols/shelly/index.js');

var client = net.create(link, { maxSockets: 1 });
var store = entities.createStore({ optimistic: true });
var address = shelly.addressOf(oih.endpoint);          // { host, port, coapHost }

shelly.connect({
  client: client, store: store, link: link,
  host: address.host, port: address.port, coapHost: address.coapHost,
  auth: { username: 'admin', password: '…' },          // or null
  onState: function (state) { /* { phase, transport, error } */ },
}).then(function (device) {
  store.handle(function (call) { return device.handle(call); });
});
```

## Generations

`GET /shelly` needs no password on any device. Without a `gen` member it is
the first generation; otherwise `gen` is 2 (Plus, Pro), 3 or 4, which all
speak the same RPC.

| | First generation | Second generation and later |
| --- | --- | --- |
| Read | `GET /settings`, `GET /status` | `Shelly.GetDeviceInfo`, `Shelly.GetConfig`, `Shelly.GetStatus` |
| Control | `/relay/N?turn=`, `/roller/N?go=`, `/light/N`, `/color/N`, `/white/N` | `Switch.Set`, `Cover.*`, `Light.Set`, `RGB.Set`, `RGBW.Set`, `CCT.Set`, `RGBCCT.Set`, `Boolean.Set`, `Number.Set`, `Enum.Set`, `Button.Trigger` |
| Changes | CoIoT (CoAP, UDP 5683) through the link's `datagram`, else `/status` polled every 5 s | `NotifyStatus`, `NotifyFullStatus`, `NotifyEvent` on the WebSocket `/rpc`; `Shelly.GetStatus` every 60 s, every 5 s over HTTP while the WebSocket is down |
| Password | HTTP Basic, any user name | user `admin`; SHA-256 digest in the RPC frame (WebSocket) or HTTP Digest (`POST /rpc`) |

### CoIoT

The devices multicast their status to `224.0.1.187:5683`. The link's
`datagram` channel is one UDP socket on the gateway that does not join the
group, so `coiot.js` asks instead: a CoAP GET of `/cit/s` to the device every
3 s, and when the values (`G`) of the answer change, `/status` is read again.
While answers come, `/status` is polled only every 30 s (`transport:
"coiot"`); without the channel or without answers every 5 s (`"http"`).
Battery devices that sleep (H&T, Door/Window, Flood) answer only while awake.

## Members

| | |
| --- | --- |
| `probe(client, host, port)` | `{ gen, model, app, mac, id, name, auth, firmware, raw }` |
| `connect(options)` | As above; resolves with `{ gen, info, state, handle(call), refresh(), setAuth(auth), close() }`. `state.phase` is `connecting`, `online`, `offline` or `auth` (a password is needed or wrong). Options also `name`, `onEvent(event)` (RPC `NotifyEvent`), `coiot` (a shared `coiot.Channel` for several devices). |
| `addressOf(endpoint)` | `{ host, port }` for HTTP and `coapHost`, the device's IPv4 address (`ha.host`, `remoteHost` or `host` when it is not a loopback address), or null |
| `discover(link, { mac, instance, timeout })` | Finds a device again with mDNS (`_shelly._tcp`, then `_http._tcp` instances named `shelly*`): `{ host, port, name, type }` or null |
| `coiot` | `encodeRequest(path)`, `decode(bytes)` → `{ type, code, device, payload }`, `statusValues(payload)`, `open(link)` → `Channel` (`request(host, path)`, `subscribe(host, mac, fn)`, `close()`) |
| `rpc` | `RpcClient` (`open`, `call`, `onNotification`, `onClose`, `setPassword`, `close`), `Digest` |
| `rpcEntities.describe(device)`, `blockEntities.describe(device)` | The entity descriptions of a configuration and status, for tests |

Errors are `OihError`s with a `code`: `unauthorized`, `rpc` (with `rpcCode`),
`timeout`, `closed`, `protocol`, and those of `net`.

## Entities

Entity ids are `<domain>.shelly_<mac>_<component>_<id>[_<value>]`, with the MAC
in lower-case hex, so several devices fit into one store.

- **Second generation**: `switch:N` (a light when its consumption type is
  `light`), `cover:N` (position when `pos_control`, tilt when `slat.enable`),
  `light:N`, `cct:N`, `rgb:N`, `rgbw:N`, `rgbcct:N`, the virtual `boolean`,
  `number`, `enum`, `button`, `input:N` (binary sensor for type `switch`,
  sensor for `analog` and `count`), `smoke`, `flood`, `cloud`; sensors for
  power, apparent power, voltage, current, power factor, frequency, energy
  and returned energy (kWh) of `switch`, `cover`, lights, `pm1`, `em1`,
  `em1data`, `em` (per phase and total), `emdata`, and `temperature`,
  `humidity`, `illuminance`, `voltmeter`, `devicepower`, `wifi`.
- **First generation**: relays (a light when the appliance type is `light`;
  none in roller mode), rollers, lights (RGBW2 in colour or white mode,
  bulbs with colour and white, Duo and dimmers), meters and emeters, inputs
  that are not momentary, device temperature, temperature, humidity,
  illuminance, battery, door, motion, flood, smoke, external sensors, Wi-Fi
  signal, cloud.

Not here (yet): thermostats and TRVs, BLU devices and BLE provisioning,
scripts, firmware updates, the outbound WebSocket that sleeping
second-generation devices use, and buttons' events as entities (`onEvent`
passes them on).
