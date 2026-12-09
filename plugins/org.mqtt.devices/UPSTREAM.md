# Upstream

This mini program is written after the Home Assistant integrations `mqtt` (MQTT) and
`tasmota` (Tasmota). No code of Home Assistant or of the libraries is copied: the
protocols are rewritten in JavaScript (`libs/protocols/mqtt`) after the integrations,
the MQTT 3.1.1 standard and the libraries they pin below. Update this file when you
follow a newer Home Assistant or library version.

| | |
| --- | --- |
| Home Assistant | [home-assistant/core](https://github.com/home-assistant/core) at `64337aea90fb2c2bf541bc2854882e7b0017b3fe` |
| Integrations | [`homeassistant/components/mqtt`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/mqtt), [`homeassistant/components/tasmota`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/tasmota) |
| Documentation | <https://www.home-assistant.io/integrations/mqtt>, <https://www.home-assistant.io/integrations/tasmota> |
| Code owners | mqtt: @emontnemery, @jbouwh, @bdraco; tasmota: @emontnemery |
| Integration type | service (mqtt), hub (tasmota) |
| IoT class | local_push |
| Standard | [MQTT 3.1.1](https://docs.oasis-open.org/mqtt/mqtt/v3.1.1/os/mqtt-v3.1.1-os.html) (OASIS, 2014) |

## Libraries

| Library | Version | |
| --- | --- | --- |
| `paho-mqtt` | `2.1.0` | [PyPI](https://pypi.org/project/paho-mqtt/2.1.0/) |
| `HATasmota` | `0.11.0` | [PyPI](https://pypi.org/project/HATasmota/0.11.0/) (MIT) |

## Discovery

Brokers rarely announce themselves; the ones that do use `_mqtt._tcp`, which other
products share, so it is a `match.zeroconf` rule rather than an owned mDNS type. Port
mappings of 1883 (MQTT), 8883 (MQTT over TLS), 8083 and 8084 (WebSocket) list the mini
program under *Open with*. The devices behind a broker are found over MQTT itself, not by
the host.

## Not followed

- MQTT 5, and publishing with QoS 2 (QoS 2 from the broker is answered).
- The light schema `template`, and the MQTT components alarm_control_panel, camera,
  device_automation, device_tracker, event, humidifier, image, lawn_mower, notify, scene,
  siren, tag, text, update, vacuum and water_heater.
- Jinja beyond what discovery payloads use (no `{% for %}`, `states()`, `now()`, macros).
- Tasmota device triggers (buttons), shutter tilt and the status sensors.
