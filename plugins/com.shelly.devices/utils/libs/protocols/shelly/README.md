# `protocols/shelly`

[简体中文](README.zh-CN.md)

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
| Changes | CoIoT (CoAP, UDP 5683): the multicast group heard through `datagram({ listen })`, else `/cit/s` asked through `datagram`, else `/status` polled every 5 s | `NotifyStatus`, `NotifyFullStatus`, `NotifyEvent` on the WebSocket `/rpc`; `Shelly.GetStatus` every 60 s, every 5 s over HTTP while the WebSocket is down |
| Password | HTTP Basic, any user name | user `admin`; SHA-256 digest in the RPC frame (WebSocket) or HTTP Digest (`POST /rpc`) |

### CoIoT

The devices multicast their status to `224.0.1.187:5683`, at once when
something changes and about every 15 s otherwise. `coiot.open(link)` gets
it in one of two ways and the devices of a launch share the result:

- **Heard** (`transport: "multicast"`): when `link.info().capabilities` has
  `multicast`, `link.datagram({ listen: '224.0.1.187:5683' })` joins the
  group on the gateway (or the phone). Through a gateway the sender is
  `0.0.0.0:0`, so a message is matched to its device by the device option
  (3332, `type#id#revision`, the last six hex digits of the MAC address),
  and by the sender's address only when there is one. `/status` is then read
  every 60 s as a check.
- **Asked** (`transport: "coiot"`): otherwise, when the device's own IPv4
  address is known, a CoAP GET of `/cit/s` goes to it every 3 s through the
  plain `datagram` socket (which does not join the group). `/status` every
  30 s.
- **Polled** (`transport: "http"`): without either, or while nothing comes
  (no multicast for 50 s, no answer for 12 s), `/status` every 5 s.

Listening fails, and the library falls back without a word, with
`unsupported` (no capability `multicast`, an iPhone on its own network, an
app older than multicast listening) or `gateway` (the group cannot be
joined). The mini program needs no `requires.host: ["link-multicast"]` for
it: an older app would then refuse to open it instead of polling.

The values (`G`, `[[channel, id, value], …]`) go into the entities at once:
the description (`/cit/d` over HTTP after the first read, else asked over
CoAP) names each value, and `coiot.toStatus` turns them into the `/status`
members they stand for (`relays[n].ison`, `meters[n].power`,
`rollers[n].current_pos`, `lights[n].brightness`, `tmp.tC`, `bat.value`, …).
A value that changed without such a member triggers a read of `/status`.
Through the server datagrams that arrived together may come as one block;
`coiot.decodeAll` splits it after each JSON payload and drops what it cannot
read, and the next announcement or the poll makes up for it.

Battery devices that sleep (H&T, Door/Window, Flood) answer HTTP only while
awake. Heard on the group, they are not polled: their reports update the
entities, a report after a failed read triggers a new one, and a failed read
leaves the last values in place. Without the group they are polled like the
others and are unavailable while they sleep.

## Members

| | |
| --- | --- |
| `probe(client, host, port)` | `{ gen, model, app, mac, id, name, auth, firmware, raw }` |
| `connect(options)` | As above; resolves with `{ gen, info, state, handle(call), refresh(), setAuth(auth), close() }`. `state.phase` is `connecting`, `online`, `offline` or `auth` (a password is needed or wrong). Options also `name`, `onEvent(event)` (RPC `NotifyEvent`), `coiot` (a shared `coiot.Channel` for several devices). |
| `addressOf(endpoint)` | `{ host, port }` for HTTP and `coapHost`, the device's IPv4 address (`ha.host`, `remoteHost` or `host` when it is not a loopback address), or null |
| `discover(link, { mac, instance, timeout })` | Finds a device again with mDNS (`_shelly._tcp`, then `_http._tcp` instances named `shelly*`): `{ host, port, name, type }` or null |
| `coiot` | `encodeRequest(path)`, `decode(bytes)` → `{ type, code, device, payload }`, `decodeAll(bytes)` → messages of a block, `statusValues(payload)`, `describe(payload)` (of `/cit/d`), `toStatus(sensors, values)`, `applyStatus(status, patch)`, `listen(link)` → multicast channel or null, `open(link, { ask, listen })` → `Channel` (`request(host, path)`, `listening()`, `subscribe(host, mac, fn)`, `close()`) or null |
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
