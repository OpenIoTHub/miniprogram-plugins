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
(CoIoT, CoAP on UDP 5683, of the first generation: the multicast group heard with
`datagram({ listen })`, and the socket that asks a device) and `mdns` (finding a device of a record
again when its address changed).

`requires.host` stays `["link"]` and does **not** list `link-multicast`: an app without that
feature refuses to open a mini program that requires it, and this one works without it (it asks the
device or polls). Whether the group can be heard is found out at run time: the capability
`multicast` in `link.info()`, and `datagram({ listen })` not failing with `unsupported` (an iPhone on
its own network, an older app) or `gateway`.

## What is followed and what is not

| Home Assistant / aioshelly | Here |
| --- | --- |
| Gen1: `/shelly`, `/settings`, `/status`, control by `/relay`, `/roller`, `/light`, `/color`, `/white` | Same |
| Gen1: CoIoT multicast listener on 224.0.1.187:5683, `cit/d` blocks for the entities | The group is heard through `link.datagram({ listen: '224.0.1.187:5683' })` where the link can; messages are matched by the device option (the sender is `0.0.0.0` through a gateway). Otherwise GET `/cit/s` every 3 s to the device, otherwise `/status` every 5 s. Entities come from `/status`; `/cit/d` names the CoIoT values so they update the entities directly, and values it does not name trigger a read of `/status` |
| Gen1: sleeping devices kept from CoIoT and the last values | Same while the group is heard (not polled, last values kept); without it they are polled and unavailable while asleep |
| Gen1: HTTP Basic authentication | Same |
| Gen2+: WebSocket `/rpc`, `NotifyStatus` / `NotifyFullStatus` / `NotifyEvent`, digest in the frame, poll every 60 s | Same; HTTP `POST /rpc` (HTTP Digest) every 5 s while the WebSocket is down |
| Gen2+: outbound WebSocket server for sleeping devices | Not possible in a mini program; sleeping devices are read while awake |
| Credentials in the config entry | `link.config.device(<record>).auth` (`{ username, password }`), synced with the account; saving a password adds a device record. Without the link, `oih.storage.device` on the phone |
| Climate (TRV, Wall Display thermostat), BLU TRV, update, event, text, camera, media, IR | Not yet |
