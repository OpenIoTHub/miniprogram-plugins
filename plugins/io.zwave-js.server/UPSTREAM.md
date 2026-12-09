# Upstream

This mini program is written after the Home Assistant integration `zwave_js` (Z-Wave).
No code of Home Assistant is copied: the protocol is rewritten in JavaScript after the
integration and the libraries it pins below. Update this file when you follow a newer
Home Assistant or library version.

| | |
| --- | --- |
| Home Assistant | [home-assistant/core](https://github.com/home-assistant/core) at `64337aea90fb2c2bf541bc2854882e7b0017b3fe` |
| Integration | [`homeassistant/components/zwave_js`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/zwave_js) |
| Documentation | <https://www.home-assistant.io/integrations/zwave_js> |
| Code owners | @home-assistant/z-wave |
| Integration type | hub |
| IoT class | local_push |
| Quality scale | — |
| Categories | hubs_protocols.wireless_protocols |
| Connectivity | zwave |
| Lane, family | mdns_tcp, zwave_js (ha-device-classes.json) |

## Libraries

| Library | Version | |
| --- | --- | --- |
| `zwave-js-server-python` | `0.75.0` | [PyPI](https://pypi.org/project/zwave-js-server-python/0.75.0/) |

The protocol lives in the shared library `libs/protocols/zwavejs` (version
1.0.0, schema 52 as zwave-js-server-python 0.75.0 speaks it; see its
README). Consulted, not copied:

- Home Assistant `zwave_js`: `discovery.py` and `discovery_data_template.py`
  (which values become which entities), `light.py`, `cover.py`, `fan.py`,
  `climate.py`, `lock.py`, `switch.py`, `sensor.py`, `binary_sensor.py`,
  `number.py`, `button.py` (states, attributes, services), `api.py`
  (`add_node`, `remove_node`, `grant_security_classes`,
  `validate_dsk_and_enter_pin`, `remove_failed_node`), `config_flow.py`
  (mDNS discovery of the server), `helpers.py`, `const.py`.
- zwave-js-server-python 0.75.0: `client.py` (version message, `initialize`,
  `start_listening`, results and errors), `const/` (schema range, command
  classes, enums), `model/node/`, `model/controller/`, `model/value.py`,
  `model/driver.py` (commands, events, value ids).

## Discovery

- `match.zeroconf`: `_zwave-js-server._tcp`, which Z-Wave JS Server and
  Z-Wave JS UI announce (TXT `homeId`).
- `match.openWith`: TCP mappings, port 3000 first.

The manifest's four `usb` rules (below) are left out, and with them the
`serial` permission: the mini program does not run the Z-Wave stack, it talks
to a Z-Wave JS Server that owns the stick. HA's add-on management (installing
and configuring the Z-Wave JS add-on, its network keys, the USB path) has no
counterpart either.

## Left out

Firmware updates, network rebuild and healing, configuration parameters,
associations, Smart Start provisioning and QR codes, node statistics,
multicast, Central Scene and Entry Control events as entities, HA's
per-product discovery overrides, renaming nodes from the page (the library
has `setName` and `setLocation`), and HA's repairs and diagnostics.

### Known USB devices (not matched)

| vid:pid | Description | Devices |
| --- | --- | --- |
| `0658:0200` |  | Aeotec Z-Stick Gen5+, Z-WaveMe UZB |
| `10C4:8A2A` | `*z-wave*` | Nortek HUSBZB-1 |
| `303A:4001` | `*nabu casa zwa-2*` | Nabu Casa Connect ZWA-2 |
| `10C4:EA60` | `*sonoff*zwave*` | SONOFF ZWave 800 Dongle Plus ZG23 |
