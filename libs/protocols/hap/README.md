# hap

[简体中文](README.zh-CN.md)

The HomeKit Accessory Protocol for IP accessories (`_hap._tcp`), on the TCP
of the link (sdk/link.js) or the container. Protocol behaviour follows
aiohomekit 4.0.1 and the entities follow Home Assistant's
`homekit_controller` at 64337aea; both were read for comparison only, and no
code was copied.

Requires `bytes`, `crypto`, `net` and `entities`. Call
`await crypto.random.ready()` before pairing (the library does it itself in
the controller and storage).

```js
var hap = require('../../utils/libs/protocols/hap/index.js');
```

| File | |
| --- | --- |
| `tlv8.js` | TLV8 encode/decode (long values split at 255 bytes and joined again), `TYPE`, `METHOD`, `ERROR`, `errorOf(map, stage)`. |
| `pairing.js` | `setupCode(text, insecure)`, `createIdentity()`, `pairSetup(post, options)` (M1–M6, SRP-6a 3072/SHA-512), `pairVerify(post, pairing)` (M1–M4, X25519) → session keys. |
| `session.js` | `Connection(host, port, { link, route, timeout, requestTimeout })`: HTTP/1.1 requests one at a time, `EVENT/1.0` messages, and after `secure(keys)` the ChaCha20-Poly1305 frames (≤1024 bytes, 64-bit counter nonces). |
| `client.js` | `pair(options)`, `connect(options)` → `Client` (`accessories()`, `get(ids, flags)`, `put(writes)`, `subscribe(ids, on)`, `listPairings()`, `addPairing()`, `removePairing(id?)`, `on('event'|'close')`), `identify(options)` for accessories that are not paired. |
| `model.js` | `parse(accessories)` → `{ accessories, characteristics }` with `Characteristic.coerce(value)` (format, range, step). |
| `discovery.js` | `browse(link)`, `find(link, id)`, `parseTxt`, `fromService`, `fromEndpoint(oih.endpoint)`, `pairWithAuth(ff)`. |
| `controller.js` | One paired accessory kept connected: Pair Verify on every connection, events for `ev` characteristics, polling (60 s) for the others, reconnect 0.5 s → 60 s (×1.5), `locate()` before a reconnect. `write`, `refresh`, `identify`, `unpair`, `close`. |
| `storage.js` | `identity(link)`, `savePairing(link, pairing, where, name)`, `loadPairing(link, recordId)`, `findRecord`, `listPaired`, `updateAddress`, `forget`. |
| `entities.js` | The HomeKit → libs/entities tables (`SERVICES`, `CHARACTERISTICS`), `build(db, values, { id, name })`, `read(entry)`, `writesFor(entry, db, service, data, entity)`. |
| `bridge.js` | `create(store)` → `add(controller, { id, name })`, `remove(id)`: entities, availability and calls. |

## Pairing and keys

```js
var identity = await hap.storage.identity(link);          // once per account
var result = await hap.pair({ link: link, host: host, port: port, pin: hap.setupCode('123-45-678'), identity: identity });
var record = await hap.storage.savePairing(link, result, { name: name, host: host, port: port });
var controller = hap.controllerFor(link, record, result);
hap.bridge.create(store).add(controller, { id: result.AccessoryPairingID, name: name });
controller.start();
```

- `link.config` `identity` (account): `{ pairingId, ltsk, ltpk }`, hex, the
  Ed25519 seed and public key of this controller.
- Device record (`link.devices`) per accessory, hints `{ mdnsType: '_hap._tcp',
  id, instance, host, port }`; its config `pairing` holds the pairing in
  aiohomekit's names, so it can be moved to or from a Home Assistant config
  entry: `{ AccessoryPairingID, AccessoryLTPK, iOSPairingId, iOSDeviceLTSK,
  iOSDeviceLTPK, AccessoryIP, AccessoryPort, Connection: 'IP' }`.

## Errors

`OihError` with `code`: `bad_code`, `insecure_code`, `authentication`
(wrong setup code, or Pair Verify refused: the accessory forgot us),
`backoff`, `max_peers`, `max_tries`, `unavailable`, `busy`, `unknown` (TLV
errors, with `hapError` and `retryDelay`), `pairing_id`, `protocol`,
`decrypt`, `timeout`, `closed`, `not_paired` (HTTP 470), `http_<status>`,
`write` (with `failed` rows), `no_link`, `unsupported`, `bad_request`.

## Entities

As Home Assistant's platforms: lightbulb → light (onoff/brightness/
color_temp/hs, mireds ↔ kelvin, brightness ×255/100), switch and outlet →
switch (`outlet_in_use`), faucet and valve → switch on Active (valve
attributes `in_use`, `is_configured`, `remaining_duration`), thermostat and
heater-cooler → climate, garage door → cover (`garage`), window covering and
window → cover with position and tilt, lock mechanism → lock, fan, fan v2 and
air purifier → fan (speed range min+1..max, direction, oscillation, preset
`auto`), motion/contact/smoke/CO/occupancy/leak → binary_sensor, battery →
sensor or low-battery binary_sensor, temperature/humidity/light/CO2 sensors
→ sensor. Characteristic entities: temperature and humidity outside their
sensors, CO2 level, air quality and the densities, filter life, air purifier
state (enum), filter change, low battery, fault (binary_sensor), lock
physical controls and mute (switch), set duration (number), temperature
display units and air purifier mode (select), identify (button).

Not mapped (yet): security system, humidifier-dehumidifier, television and
input sources, cameras and doorbells, stateless programmable switches
(events), irrigation system, slats, vendor characteristics (Eve, Ecobee,
Aqara, …), Thread (`_hap._udp`) and Bluetooth accessories.
