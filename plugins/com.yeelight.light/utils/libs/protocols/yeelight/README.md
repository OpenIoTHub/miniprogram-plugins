# libs/protocols/yeelight

[简体中文](README.zh-CN.md)

Yeelight LAN control for mini programs. Requires `bytes` and `net`. Written
after the Yeelight WiFi Light Inter-Operation Specification, the `yeelight`
library 0.7.16 and Home Assistant's `yeelight` at `64337aea`; no code of them
is copied. The lamp's *LAN control* must be on (Yeelight app, lamp
settings).

```js
var net = require('../../utils/libs/net/index.js');
var yeelight = require('../../utils/libs/protocols/yeelight/index.js');

yeelight.open(link).then(function (udp) {             // the link's datagram channel
  return yeelight.search(udp, { timeout: 3000 });     // [{ id, host, port, model, support, name, … }]
}).then(function (lamps) {
  var lamp = lamps[0];
  var driver = yeelight.attach({
    net: net.create(link), store: store,
    host: lamp.host, port: lamp.port, id: lamp.id, model: lamp.model, support: lamp.support, name: lamp.name,
  });
});
```

| File | |
| --- | --- |
| `discovery.js` | `search(transport, { timeout, hosts, onFound })`: `M-SEARCH` with `ST: wifi_bulb` to 239.255.255.250:1982, three times; `parseAnswer(bytes, text or hex)` reads an answer (or the `ha.payload` of a discovered endpoint); `searchMessage()` |
| `transport.js` | `open(link, { route })`: one UDP socket, as in `protocols/miio` |
| `client.js` | `Client({ net, host, port, timeout })`: `connect()`, `send(method, params)`, `getProps(names)`, events `connect`, `props`, `close` |
| `light.js` | `attach({ net, store, host, port, id, model, support, name, deviceId, room, transition, interval, handle, onError, onState })` |

## Entities

- **Light**: on and off, brightness, colour temperature (range by model:
  1700–6500 K for colour lamps, strips and bedside lamps, 2700–6500 K for
  ceiling and white lamps, none for `mono*`), hue and saturation for colour
  lamps (`set_hsv`; the RGB colour is read back as `rgb_color`), transitions
  (`smooth` with the duration, `sudden` below 30 ms; default 350 ms as HA),
  and effects: colour flows of this library (`Color loop`, `Party`, `Pulse`,
  `Candle flicker`, `Sunrise`, `Sunset`) and `Stop`.
- **Background light** (`bg_*` methods of ceiling lamps): the same without
  effects.
- **Night light** (moonlight mode of ceiling lamps, `active_mode`): a switch;
  on is `set_power on … 5`, off returns to the normal mode.

What the lamp supports comes from the `support` list of the search answer;
without it (a lamp added by its address) from which properties `get_prop`
answers. Changes arrive as `props` pushes; the driver reads everything after
each connection and every 60 s, and reconnects after 2, 5, 15, then every 30
seconds.

## Not here

Music mode (the lamp connects back to the phone), `cron_*` timers,
`set_scene` and custom flows given by the user, `set_name`, the HA services
`set_mode` / `start_flow` / `set_*_scene`. A lamp takes about 60 commands a
minute per connection; the driver does not throttle.

Tests: `tests/yeelight-*.test.mjs` (to be run in the central test task).
