# Upstream

This mini program is written after the Home Assistant integration `shelly` (Shelly).
No code of Home Assistant is copied: the protocol is rewritten in JavaScript after the
integration and the libraries it pins below. Update this file when you follow a newer
Home Assistant or library version.

| | |
| --- | --- |
| Home Assistant | [home-assistant/core](https://github.com/home-assistant/core) at `64337aea90fb2c2bf541bc2854882e7b0017b3fe` |
| Integration | [`homeassistant/components/shelly`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/shelly) |
| Documentation | <https://www.home-assistant.io/integrations/shelly> |
| Code owners | @bieniu, @thecode, @chemelli74, @bdraco |
| Integration type | device |
| IoT class | local_push |
| Quality scale | platinum |
| Categories | plugs_switches, lighting.bulbs_lamps, energy.meters_monitoring |
| Connectivity | network |
| Lane, family | mdns_tcp, shelly (ha-device-classes.json) |

## Libraries

| Library | Version | |
| --- | --- | --- |
| `aioshelly` | `14.8.0` | [PyPI](https://pypi.org/project/aioshelly/14.8.0/) |

The protocol is in [`libs/protocols/shelly`](../../libs/protocols/shelly/README.md)
(copied to `utils/libs/protocols/shelly/`), written after `aioshelly` 14.8.0
(`common.py`, `block_device/device.py`, `block_device/coap.py`,
`rpc_device/device.py`, `rpc_device/wsrpc.py`) and the entity descriptions of
the integration (`switch.py`, `cover.py`, `light.py`, `sensor.py`,
`binary_sensor.py`, `number.py`, `select.py`, `button.py`, `utils.py`).

## Discovery

`npm run new -- --from-ha` took these rules into `oih.plugin.json` from the manifest:

- `match.zeroconf`: 2 rules, kept: `_http._tcp` instances named `shelly*` (which wins over the
  built-in web plugin that owns `_http._tcp`, STANDARD.md 2.2) and `_shelly._tcp`.
- `match.ble`: 2 rules (`localName` `Shelly*`, `manufacturerId` 2985), **left out**: they find BLU
  devices and the Bluetooth provisioning of new devices, which this mini program does not speak
  (the link's `ble` channel is not available yet). The Bluetooth devices belong to a later task.

`match.openWith` (TCP) is added so a port mapping of a Shelly can be opened by hand.

`permissions.network` is `tcp` (HTTP and the WebSocket to the device through the link), `datagram`
(CoIoT, CoAP on UDP 5683, of the first generation) and `mdns` (finding a device of a record again
when its address changed).

## What is followed and what is not

| Home Assistant / aioshelly | Here |
| --- | --- |
| Gen1: `/shelly`, `/settings`, `/status`, control by `/relay`, `/roller`, `/light`, `/color`, `/white` | Same |
| Gen1: CoIoT multicast listener on 224.0.1.187:5683, `cit/d` blocks for the entities | The link's datagram socket does not join the group: GET `/cit/s` every 3 s to the device, `/status` read again when the values change; entities come from `/status` |
| Gen1: HTTP Basic authentication | Same |
| Gen2+: WebSocket `/rpc`, `NotifyStatus` / `NotifyFullStatus` / `NotifyEvent`, digest in the frame, poll every 60 s | Same; HTTP `POST /rpc` (HTTP Digest) every 5 s while the WebSocket is down |
| Gen2+: outbound WebSocket server for sleeping devices | Not possible in a mini program; sleeping devices are read while awake |
| Credentials in the config entry | `link.config.device(<record>).auth` (`{ username, password }`), synced with the account; saving a password adds a device record. Without the link, `oih.storage.device` on the phone |
| Climate (TRV, Wall Display thermostat), BLU TRV, update, event, text, camera, media, IR | Not yet |
