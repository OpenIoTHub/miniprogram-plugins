# `protocols/mqtt`

[简体中文](README.zh-CN.md)

An MQTT 3.1.1 client (CONNECT with a user name and password, a will, a
keepalive, SUBSCRIBE and UNSUBSCRIBE, PUBLISH with QoS 0 and 1, retained
messages, reconnects) over TCP, TLS, WebSocket or secure WebSocket, and two
discovery protocols that turn what devices announce into entities of a
`libs/entities` store:

- Home Assistant MQTT discovery (`homeassistant/<component>/…/config`), as
  sent by Zigbee2MQTT, ESPHome (MQTT mode), Tasmota (SetOption19 1),
  OpenMQTTGateway, Shelly and many others;
- Tasmota's own discovery (`tasmota/discovery/<MAC>/…`, the default since
  Tasmota 9.2).

Written after the MQTT 3.1.1 standard (OASIS, 2014), paho-mqtt 2.1.0, Home
Assistant's `components/mqtt` (commit `64337aea`) and HATasmota 0.11.0. No
code of them is copied. Requires `bytes` and `net`; the discovery takes a
store object and does not require `entities` itself. MQTT 5 is not
supported.

```js
var link = require('../../utils/link.js').of(oih.context);
var entities = require('../../utils/libs/entities/index.js');
var mqtt = require('../../utils/libs/protocols/mqtt/index.js');

var client = mqtt.connect(link, {
  host: '192.168.1.10', port: 1883,           // transport: 'tcp' (default), 'tls', 'ws', 'wss'
  username: 'oih', password: 'secret',
  will: { topic: 'oih/status', payload: 'offline', retain: true },
});
client.on('state', function (state) { /* idle, connecting, connected, waiting, ending, closed */ });
client.on('end', function (info) { /* gave up: info.error.code is forbidden, unsupported, … */ });

var off = client.watch('zigbee2mqtt/+/availability', function (message) {
  console.log(message.topic, message.text(), message.retain);
});
client.publish('oih/status', 'online', { qos: 1, retain: true });

var store = entities.createStore();
var discovery = mqtt.attach(client, store, { ha: true, tasmota: true });
// store.list(), store.groups(), store.call('light.kitchen', 'turn_on', { brightness: 128 })
```

## Transports

`transport` picks the byte stream (`transport.js`); `mqtt.check(link,
options)` tells without opening anything whether a setting can work in this
container (`{ ok, route, code?, message? }`), for a settings page.
`mqtt.linkHasTls(link)` is `link.supports('tls')` with the checks around it
(a link, the `tcp` channel): whether the app makes TLS connections on the
link. A page can grey out TLS with it and say that the app needs updating.

A mini program that offers TLS should not declare `requires.host:
["link-tls"]` just for it: that keeps the whole mini program from opening on
older apps, where plain MQTT and WebSocket still work. Check at run time
instead, as above.

| `transport` | Default port | How |
| --- | --- | --- |
| `tcp` | 1883 | `net.connect` of libs/net: through the link, or straight from the container (`route`: `auto`, `link`, `direct`) |
| `tls` | 8883 | `net.connect(link, host, port, { tls })` of libs/net (1.1.0) on the link, the app making the TLS connection and handing over plain bytes. Needs `link.supports('tls')`: without it, or with `route: 'direct'`, the client ends with `unsupported` ("this version of the OpenIoTHub app cannot open TLS connections yet …") before connecting. `options.tls` goes to the link unchanged: `true` or `'verify'` (default), `'insecure'` (self-signed brokers), or `{ mode, serverName, alpn, cert, key }` (client certificates). A certificate that does not verify ends the client with `tls_certificate`; other handshake failures are `tls_handshake` and tried again. The certificate is on `client.stream.peerCertificate` (DER) for pinning |
| `ws` | 80 | `net.webSocket` of libs/net (`path`, default `/`; `protocols`, default `['mqtt']`; `headers`) |
| `wss` | 443 | with `link.supports('tls')`: `net.webSocket(link, { …, tls })` on the link, `options.tls` as for `tls` (the `Host` header carries `tls.serverName` or the host), `client.stream.peerCertificate` set. Without it, `route: 'auto'` (default) and `'direct'` use `wx.connectSocket` of the container (it always verifies the certificate; `options.tls` is not used), and `route: 'link'` ends with `unsupported` |

Brokers usually serve WebSocket on a path: Mosquitto on its own listener with
any path, EMQX and HiveMQ on `/mqtt`.

## Client

`new mqtt.Client(link, options).start()`, or `mqtt.connect(link, options)`.
`link` is the object of `sdk/link.js` or null (direct connections only).

| Option | Default | |
| --- | --- | --- |
| `host`, `port`, `transport`, `route`, `tls`, `path`, `protocols`, `headers` | | see Transports |
| `clientId` | `oih-` and 12 hex digits | |
| `username`, `password` | none | a password needs a user name (MQTT 3.1.1) |
| `keepalive` | 60 | seconds; 0 turns pings off |
| `cleanSession` | true | false: the broker keeps subscriptions and QoS 1 messages while away |
| `will` | none | `{ topic, payload, qos, retain }` |
| `protocolVersion` | 4 | 3 for MQTT 3.1 brokers (`MQIsdp`) |
| `reconnect` | true | false, or `{ min, max }` in ms (default 1000 to 30000, doubling, with jitter) |
| `connectTimeout` | 10000 | ms for the stream and CONNACK |
| `maxPacket` | 4 MiB | bigger packets from the broker close the connection (`too_large`) |
| `queueLimit` | 100 | QoS 0 messages kept while offline |

Methods:

- `subscribe(filters, { qos })` — a filter, a list, or `{ filter: qos }`.
  Resolves with `[{ topic, qos }]` (granted); rejects `refused` when the
  broker refused one. Subscriptions are made again after every reconnect
  without a session.
- `unsubscribe(filters)`.
- `watch(filter, listener, { qos })` — `listener(message)` for matching
  messages; subscribes for the first listener of a filter and unsubscribes
  after the last. Returns the function that removes the listener. Use either
  `watch` or `subscribe` for a filter.
- `publish(topic, payload, { qos: 0 | 1, retain })` — `payload`: text,
  bytes (`Uint8Array`, `ArrayBuffer`), a number or boolean (as text), other
  values as JSON. QoS 0 resolves when written or queued; QoS 1 when
  acknowledged, and is resent (DUP) after a reconnect until it is.
- `opened()` — resolves when connected.
- `reconnectNow()` — skips the wait (for example in a page's `onShow`).
- `end()` — DISCONNECT (the broker drops the will), close, reject what waits.

Events (`on(name, listener)` returns the function that removes it): `state`,
`connect` (`{ sessionPresent }`), `close` (`{ error }`), `reconnect`
(`{ attempt, delay, error }`), `message` (every message), `error`, `end`
(`{ error }`). A `Message` has `topic`, `payload` (`Uint8Array`), `qos`,
`retain`, `dup`, `text()` and `json()`.

A QoS 2 message from the broker is answered (PUBREC, PUBCOMP) and delivered
once; the client never publishes with QoS 2.

### Errors

`OihError` with a `code`:

| Code | When | Tried again |
| --- | --- | --- |
| `bad_request` | a wrong option, topic or filter | no |
| `unsupported` | a transport this container or app lacks | no |
| `forbidden` | CONNACK 4 (bad user name or password) or 5 (not authorised); `tcp` missing from `permissions.network` | no |
| `refused` | CONNACK 1 (protocol version) or 2 (client id); a refused subscription (rejects that call only) | no |
| `unavailable` | CONNACK 3 (server unavailable) | yes |
| `tls_certificate` | the broker's certificate does not verify (`tls: 'verify'`) | no |
| `unreachable`, `timeout`, `closed`, `protocol`, `too_large`, `offline`, `tls_handshake` | network and broker trouble | yes |

## Topics, packets, templates

- `mqtt.topic`: `isTopic`, `isFilter`, `matches(filter, topic)` (`+`, `#`;
  `$SYS/…` topics do not match filters that start with a wildcard),
  `levels`.
- `mqtt.packet`: `encode(packet)`, `decode(bytes)`, `new Reader({ maxPacket })`
  (`push(bytes)` returns the whole packets), for tests and tools.
- `mqtt.template`: the part of Jinja that discovery payloads use.
  `compile(source)` → `{ ok, render(variables) }` or `{ ok: false, error }`;
  `payloadVariables(text)` → `{ value, value_json }`. Expressions (members,
  indexes, arithmetic, comparisons, `and`/`or`/`not`, `in`, `if … else`,
  `~`, lists and dicts), the filters `int float round default lower upper
  capitalize title string trim abs bool tojson from_json is_defined replace
  length join first last list min max`, the functions `float int bool str
  round abs min max iif`, the tests `defined undefined none number string
  boolean mapping iterable`, the methods `get lower upper strip startswith
  endswith split replace keys values items`, and the statements `{% set %}`
  and `{% if %}…{% elif %}…{% else %}…{% endif %}`. Anything else — `{% for
  %}`, `states()`, `now()`, macros — makes the template unsupported.

## Home Assistant MQTT discovery

`new mqtt.Discovery(client, store, options).start()` (or `attach`) watches
`<prefix>/#` (`prefix` default `homeassistant`):

- `<prefix>/<component>/[<node_id>/]<object_id>/config` with one component,
  and `<prefix>/device/[<node_id>/]<object_id>/config` with `components`
  (each with `platform`), the shared options and `child_devices`. An empty
  payload removes; a changed payload replaces the entity and keeps its id
  and state.
- Abbreviations (`stat_t`, `cmd_t`, `dev`, `ids`, `o`, `cmps`, …) are expanded
  everywhere HA expands them; `~` at the start or end of a `…topic` is the
  topic base.
- `device` makes a store device (`deviceId` `mqtt:` + its first identifier,
  else its first connection); entities without a device stay loose.
- `availability_topic` or `availability` (`availability_mode` `all`, `any`,
  `latest`; `online`/`offline` by default; `value_template`) and the
  connection to the broker set `available`. `expire_after` too.
- `json_attributes_topic` (and its template) fills the attribute
  `mqtt_attributes`.
- The entity id is the domain and `default_entity_id` or `object_id`, else
  the device's name and `name` (the device's name alone for `name: null`),
  else `<node_id>_<object_id>`; the name is `name`, the device's name for
  `name: null`, or the object id. A device discovery payload's `~` and shared
  options go to every component that does not set them.
- `enabled_by_default: false` components are left out unless
  `includeDisabled`.
- A template the library does not understand is listed in the attribute
  `unsupported_templates`; a state template that fails ignores the message,
  a command template that fails rejects the call with `unsupported`.

| Component | |
| --- | --- |
| `switch` | `payload_on/off`, `state_on/off`, optimistic |
| `light` | schema `default` (brightness, `color_temp` in mireds or kelvin, hs, rgb, rgbw, rgbww, xy, white, effect, `on_command_type` first/last/brightness, colour mode topic) and `json` (`supported_color_modes`, brightness scale, colour, `color_temp`, effect, transition, flash) |
| `sensor` | numeric or text state, `unit_of_measurement`, `device_class`, `state_class`, `suggested_display_precision`, `expire_after` |
| `binary_sensor` | `payload_on/off`, `off_delay`, `expire_after` |
| `cover` | position and tilt topics and ranges, `state_open/opening/closed/closing/stopped`, `position_open/closed`, `payload_stop`, optimistic |
| `fan` | percentage (`speed_range_min/max`), presets, oscillation, direction |
| `climate` | modes, target temperature (single and range), humidity, fan, swing (and horizontal), preset, action, current temperature and humidity, `power_command_topic`, units, precision |
| `lock` | lock, unlock, open, `code_format`, states locked/unlocked/locking/unlocking/jammed/open/opening |
| `button` | `payload_press` |
| `select` | options, `select_option`, `select_next`/`select_previous` |
| `number` | `min`, `max`, `step`, `mode`, `payload_reset` |
| `valve` | open/close/stop, `reports_position`, JSON state |

Not supported (listed by `skippedComponents()` as `[{ topic, component,
reason }]`): the light schema `template`, and the components `alarm_control_panel`,
`camera`, `device_automation`, `device_tracker`, `event`, `humidifier`,
`image`, `lawn_mower`, `notify`, `scene`, `siren`, `tag`, `text`, `update`,
`vacuum`, `water_heater`.

Calls of the store go to `discovery.call({ entityId, service, data, entity
})` for entities it `owns(entityId)`; `attach` sets that up. `devices()`
lists `[{ source: 'mqtt', deviceId, identifiers, connections, name,
manufacturer, model, sw_version, …, entities }]` for device records.

## Tasmota discovery

`new mqtt.Tasmota(client, store, options).start()` watches
`<prefix>/+/+` (`prefix` default `tasmota/discovery`): `…/<MAC>/config` and
`…/<MAC>/sensors`. A device follows its full topic (`ft`, `%prefix%`,
`%topic%`, `%hostname%`, `%id%`), is available while its LWT (`tele/…/LWT`)
says `onln` and the client is connected, and is polled with `STATUS 11` and
`STATUS 10` when it comes online.

| Entity | From | Commands |
| --- | --- | --- |
| `switch` per relay (`rl` 1) | `POWER<n>` in `stat/…/RESULT`, `stat/…/POWER<n>`, `tele/…/STATE`, `STATUS11` | `POWER<n>` ON/OFF/TOGGLE |
| `light` (`rl` 2, `lt_st` 0–5: on/off, dimmer, CT, RGB, RGBW, RGBCW; `rl` 1 with SetOption30) | `POWER<n>`, `Dimmer`, `CT`, `HSBColor`, `Color`, `Scheme` | `Backlog` of `Power<n>`, `HsbColor1/2`, `CT` (153–500 mireds), `White`, `Dimmer`, `Scheme`, `Fade2`/`Speed2` for a transition |
| more dimmers (`rl` 2 with SetOption68) | `Channel<n>` | `Channel<n>` |
| `cover` per shutter (`rl` 3, two relays each) | `Shutter<k>` `Position`/`Direction` | `ShutterOpen/Close/Stop/Position<k>` |
| `fan` (`if`: Sonoff iFan) | `FanSpeed` 0–3 | `FanSpeed` |
| `binary_sensor` per switch input (`swc` ≠ −1 with SetOption114) | `Switch<n>` in `tele/…/SENSOR`, `stat/…/RESULT` | |
| `sensor` per value of `sn` | `tele/…/SENSOR`, `STATUS10` | |

Sensor units follow `TempUnit`, `PressureUnit` and `SpeedUnit`; known
quantities (temperature, humidity, pressure, power, energy, voltage, current,
illuminance, CO₂, PM, …) get HA's device class. Buttons (device triggers),
shutter tilt and status sensors (Wi-Fi, uptime) are not made.

## Device records

`attach(…).devices()` gives one list for both discoveries; a mini program
writes a device record per entry with `hints` such as `{ broker, identifiers,
source }`, and finds its entities again by `deviceId`
(`mqtt:<identifier>` or `tasmota:<mac>`).
