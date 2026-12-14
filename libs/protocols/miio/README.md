# libs/protocols/miio

[简体中文](README.zh-CN.md)

The Xiaomi miIO local protocol for mini programs: UDP port 54321, packets
encrypted with the device token. Requires `bytes` and `crypto` (MD5,
AES-128-CBC). Written after python-miio 0.5.12 and Home Assistant's
`xiaomi_miio` at `64337aea`; no code of either is copied.

```js
var miio = require('../../utils/libs/protocols/miio/index.js');

miio.open(link).then(function (udp) {               // the link's datagram channel, or wx.createUDPSocket
  return miio.discover(udp, { timeout: 3000 }).then(function (found) {
    // [{ host, port, deviceId, stamp, token }] — token only from devices not set up yet
    var device = new miio.Device({ transport: udp, host: found[0].host, token: '0123…' });
    return device.info().then(function (info) {      // { model, fw_ver, mac, … }
      var driver = miio.attach({ device: device, store: store, model: info.model, info: info });
      return driver.refresh();
    });
  });
});
```

| File | |
| --- | --- |
| `packet.js` | The 32-byte header, `hello()`, `encode(keys, deviceId, stamp, payload)`, `decode(keys, packet)`, `parseHello`, `parseJson` (repairs the JSON some firmwares write), `keys(token)`: key = MD5(token), iv = MD5(key ‖ token) |
| `transport.js` | `open(link, { route })`: one UDP socket, `send(host, port, data)`, `onMessage`, `close()`, `broadcast` / `multicast` from the gateway's capabilities (null when unknown) |
| `device.js` | `Device`: `handshake()`, `send(method, params)` (retries with a new hello on timeout, a fresh id on -9999), `info()`, `getProp(names, batch)`, `getProperties([{ siid, piid, key }])`, `setProperties([{ siid, piid, value }])`, `action(siid, aiid, inputs)` |
| `discovery.js` | `discover(transport, { address, hosts, timeout, onFound })`, `parseInstance(name)` for `_miio._udp` names (`zhimi-airpurifier-mb3_miio123` → model and device id) |
| `models.js` | Specs: miIO and MIoT properties of a model family and its entities (below). `specOf(model)` |
| `driver.js` | `attach({ device, store, model, info, deviceId, name, room, interval, handle, onError, onUpdate })`: entities in a libs/entities store, polling, calls |

## Requests

A request is `{"id", "method", "params"}` as JSON, encrypted; the answer
carries the same id with `result` or `error`. The stamp of a request is the
device's last stamp plus the seconds since, plus one. Requests to one device
go one at a time. Ids start at random and wrap at 9999; a device that already
saw an id answers from its cache or with -9999, after which the id jumps by
100. A device ignores a request with a wrong token, so a wrong token is a
`timeout`; an answer whose checksum does not match is `checksum`.

The MIoT path is generic: any model on the spec ([miot-spec.org](https://miot-spec.org))
can be read and written with `getProperties`, `setProperties` and `action`
once you know its `siid` / `piid` / `aiid`; `models.js` only names them for
the models below.

## Models

| Spec | Models | Entities |
| --- | --- | --- |
| Plug (`power`) | `chuangmi.plug.m1`, `m3`, `v2`, `hmi205`, `hmi206`, `hmi208` | switch, temperature |
| Plug (`on`) | `chuangmi.plug.v1`, `v3` | switch, USB switch, temperature |
| Power strip | `qmi.powerstrip.v1`, `zimi.powerstrip.v2` | switch, temperature, power |
| MIoT plug | `chuangmi.plug.212a01`, `cuco.plug.*` | switch (service 2, property 1) |
| Philips light | `philips.light.bulb`, `candle`, `candle2`, `downlight`, `ceiling`, `zyceiling` | light with brightness and colour temperature (cct 1–100 = 333–175 mired, as HA) |
| Philips mono | `philips.light.mono1`, `hbulb` | light with brightness |
| Purifier (miIO) | `zhimi.airpurifier.v1`–`v7`, `m1`, `m2`, `ma1`, `ma2`, `sa1`, `sa2`, `mc1`, `mc2` | fan with presets Auto / Silent / Favorite / Idle, PM2.5, humidity, temperature, filter, favourite level, buzzer, child lock, LED |
| Purifier (MIoT) | `zhimi.airpurifier.ma4`, `mb3`, `va1`, `vb2` | fan with presets and the three manual levels as a percentage, PM2.5, humidity, temperature, filter, favourite level, buzzer, child lock |
| Purifier 3C | `zhimi.airpurifier.mb4`, `zhimi.airp.mb4a` | fan with presets, PM2.5, filter, favourite speed, buzzer, child lock |
| Vacuum | `rockrobo.vacuum.*`, `roborock.vacuum.*` | vacuum (start, pause, stop, return, spot, locate, fan speed presets by model, send command), battery, last area |
| Anything else | | the model as a sensor; use `Device.send` for commands |

Optional entities appear only when the device reports their property.

## Not here

- The token from the Xiaomi cloud (needs the user's Xiaomi account): the
  user types it in. Tools that read it from the account exist outside this
  repository.
- Gateways (`lumi.gateway.*`) and their Zigbee sub-devices, humidifiers,
  fans, air monitors, heaters: their specs can be added to `models.js`.

Tests: `tests/miio-*.test.mjs` (to be run in the central test task).
