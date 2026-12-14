# broadlink

[简体中文](README.zh-CN.md)

The LAN protocol for Broadlink devices: UDP 80. Discovery sends a 0x30-byte hello to the broadcast address; the device answers with the model (product id), the MAC, the name and whether it is locked. The control header is 0x38 bytes, and the payload is encrypted with AES-128-CBC: first authenticated with the protocol's initial key (0x65), then with the session key and id the device supplies. Compared with broadlink-async 1.4.1 and Home Assistant's `broadlink` integration; comparison only, no code was copied.

Requires `bytes` and `crypto`; entities use `entities` (the plugin copies that itself).

Supported families (`types.js`; the model table is taken from broadlink-async):

| Family | Devices | Capabilities |
| --- | --- | --- |
| `rmmini`, `rmminib`, `rm5plus` | RM mini 3 and similar | Learn and send infrared codes |
| `rmpro` | RM pro / RM 2 | Infrared, radio (sweep-frequency learning), temperature |
| `rm4mini`, `rm4pro` | RM4 series | Infrared (pro also has radio), temperature and humidity (models with a sensor lead) |
| `sp1`, `sp2`, `sp2s`, `sp3`, `sp3s`, `sp4`, `sp4b` | SP plugs | On and off, night light (sp3/sp4), power and energy (sp2s/sp3s/sp4b) |
| `a1` | A1 environment sensor | Temperature, humidity, illuminance, air quality, noise |

## API

```js
var broadlink = require('../../utils/libs/protocols/broadlink/index.js');

var hub = broadlink.createHub({
  link: link, store: store, interval: 60000,
  codes: {   // code library, in HA's shape { remote: { command: base64 | [base64, …] } }
    load: function (mac) { return link.config.get('codes.' + mac); },
    save: function (mac, library) { return link.config.set('codes.' + mac, library); }
  },
  onError: function (error, entry) {}
});
var found = await hub.discover();           // [{ devtype, mac, name, locked, host, port, type }]
var entry = await hub.add(found[0]);        // or { host }: send a unicast hello first
var learning = hub.learn(entry.mac, { kind: 'ir', onStep: function (s) {} });
var code = await learning;                  // base64; learning.cancel() aborts it
await hub.saveCode(entry.mac, 'living-room TV', 'power', code);
```

| Name | Description |
| --- | --- |
| `createHub(options)` | Takes over `store.handle`. `discover`, `add`, `learn`, `saveCode`, `removeCode`, `sendCommand`, `list`, `close`. Polls every 60 seconds (A1 every 10 seconds). Marked unavailable only after 3 failures in a row (the same as HA). `discover()` without `address` fails with `unsupported` when the gateway of the link does not report broadcast. |
| `scan(udp, { address, timeout, interval, onDevice })` | Broadcasts hello (default 255.255.255.255), resends every second, and deduplicates by MAC. |
| `hello(options)` / `parseHello(data, host, port)` | The hello message and parsing of the answer (`ha.payload` can decode with it when `match.broadcast` starts). |
| `BroadlinkDevice` | `auth()`, `request(type, payload)` (resend after 1 second, 10-second timeout, match the answer by the counter, re-authenticate once when the session is no longer valid), `sendData`, `learn`, `enterLearning`/`checkData`/`sweepFrequency`/`checkFrequency`/`findRfPacket`/`cancelLearning`, `rmSensors`, `getState`/`setState`/`getEnergy`, `a1Sensors`. |
| `lookup(devtype)` | The model table: `{ family, model, manufacturer, kind, … }`. Null when the model is not supported. |

Entities: one device per RM (with temperature and humidity sensors). Each remote in the code library is a sub-device, and each command is one `button.broadlink_<mac>_<remote>_<command>` (a press sends it; a list of codes is sent in rotation, the same as HA). Plugs have `switch.broadlink_<mac>`, `switch.broadlink_<mac>_night_light`, and sensors for power, voltage, current and cumulative energy. The A1 has five sensors.

Errors are all `Error`s with `name: 'OihError'`. `code` is `timeout`, `auth`, `locked`, `device` (`deviceCode` is the device's error code), `unsupported`, `protocol`, `cancelled`, `not_found`, `bad_request` or `closed`.
