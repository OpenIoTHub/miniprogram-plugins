# Upstream

This mini program is written after the Home Assistant integration `deconz` (deCONZ).
No code of Home Assistant is copied: the protocol is rewritten in JavaScript after the
integration and the libraries it pins below. Update this file when you follow a newer
Home Assistant or library version.

| | |
| --- | --- |
| Home Assistant | [home-assistant/core](https://github.com/home-assistant/core) at `64337aea90fb2c2bf541bc2854882e7b0017b3fe` |
| Integration | [`homeassistant/components/deconz`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/deconz) |
| Documentation | <https://www.home-assistant.io/integrations/deconz> |
| Code owners | @Kane610 |
| Integration type | hub |
| IoT class | local_push |
| Quality scale | — |
| Categories | hubs_protocols.wireless_protocols |
| Connectivity | zigbee |
| Lane, family | ssdp, deconz (ha-device-classes.json) |

## Libraries

| Library | Version | |
| --- | --- | --- |
| `pydeconz` | `120` | [PyPI](https://pypi.org/project/pydeconz/120/) |

## Discovery

`npm run new -- --from-ha` took these rules into `oih.plugin.json` from the manifest:

- `match.ssdp`: 1 rule

`permissions.network` starts as `tcp`, `datagram`: adjust it to what the protocol uses.

### Changed on the way

- ssdp `{"manufacturer":"Royal Philips Electronics","manufacturerURL":"http://www.dresden-elektronik.de"}`: `manufacturerURL=http://www.dresden-elektronik.de` left out, the rule matches more
- The rule also matches a Philips Hue bridge of the first generation. The mini program
  reads `/api/config` first and stops with a message when `modelid` is not deCONZ.

## How it follows

- `utils/deconz.js`, after the integration and pydeconz 120: the REST API on the HTTP
  port of the SSDP description, pairing with `POST /api` (error 101 until the gateway is
  unlocked in Phoscon, as the config flow's link step), the whole state from
  `GET /api/<key>`, then the events of the WebSocket on `config.websocketport`
  (`changed`, `added`, `deleted`), with a full read every 60 s. Without the WebSocket the
  state is read every 5 s.
- Lights by type as the integration's platforms: plugs and on/off outputs are switches,
  window coverings and level controllable outputs covers (lift inverted), door locks
  locks, warning devices siren switches, lights with `speed` fans (four speeds), the rest
  lights with brightness, colour temperature, hue and saturation or xy, colour loop,
  flash and transition. Groups with lights are lights (`any_on`); their scenes are
  buttons that recall them.
- Sensors: temperature, humidity, pressure, light level, power, voltage, current,
  consumption, battery, air quality, particulate matter, CO2, moisture, the last button
  event, and the binary sensors open/close, presence, water, fire, CO, vibration, alarm,
  low battery and tamper; thermostats are climate entities (mode and set point), ZHA door
  locks locks. CLIP sensors and Daylight are left out, as the integration's defaults.
- The API key is kept in the gateway's device record (`link.config.device(id)`, synced
  to the user's phones) and on the phone (`oih.storage.device`).
- Not done: the deCONZ services `configure` and `device_refresh`, button events as
  device triggers, alarm control panels (ancillary control), presence sensor settings
  (sensitivity, delay), the gateway's "permit join" and the options flow.
