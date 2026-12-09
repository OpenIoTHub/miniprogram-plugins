# Upstream

This mini program is written after the Home Assistant integration `xiaomi_miio` (Xiaomi Home).
No code of Home Assistant is copied: the protocol is rewritten in JavaScript after the
integration and the libraries it pins below. Update this file when you follow a newer
Home Assistant or library version.

| | |
| --- | --- |
| Home Assistant | [home-assistant/core](https://github.com/home-assistant/core) at `64337aea90fb2c2bf541bc2854882e7b0017b3fe` |
| Integration | [`homeassistant/components/xiaomi_miio`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/xiaomi_miio) |
| Documentation | <https://www.home-assistant.io/integrations/xiaomi_miio> |
| Code owners | @rytilahti, @syssi, @starkillerOG |
| Integration type | hub |
| IoT class | local_polling |
| Quality scale | — |
| Categories | hubs_protocols.smart_home_hubs, climate.air_purifiers_humidifiers, appliances_cleaning.cleaning |
| Connectivity | cloud, network |
| Lane, family | mdns_udp, miio (ha-device-classes.json) |

## Libraries

| Library | Version | |
| --- | --- | --- |
| `construct` | `2.10.68` | [PyPI](https://pypi.org/project/construct/2.10.68/) |
| `micloud` | `0.5` | [PyPI](https://pypi.org/project/micloud/0.5/) |
| `python-miio` | `0.5.12` | [PyPI](https://pypi.org/project/python-miio/0.5.12/) |

## Discovery

`npm run new -- --from-ha` took these rules into `oih.plugin.json` from the manifest:

- `match.zeroconf`: 1 rule

`permissions.network` starts as `tcp`, `datagram`, `mdns`: adjust it to what the protocol uses.

## What this mini program follows

| | |
| --- | --- |
| Protocol | `utils/libs/protocols/miio` (this repository's `libs/protocols/miio` 1.0.0): miIO over UDP 54321, written after `python-miio` 0.5.12 (`miio/miioprotocol.py`, `miio/protocol.py`, `miio/device.py`, `miio/miot_device.py`) |
| Models | the device classes of `python-miio` 0.5.12 (`chuangmi_plug`, `powerstrip`, `philips_bulb`, `airpurifier`, `airpurifier_miot`, `integrations/vacuum/roborock`) and Home Assistant's `xiaomi_miio` `const.py`, `switch.py`, `light.py`, `fan.py`, `vacuum.py` at `64337aea`; see the README of the library for the table |
| Discovery | `match.zeroconf` `_miio._udp` (from the manifest; Yeelight's rule with `name: yeelink-*` wins over it) and `match.broadcast`: the 32-byte hello to port 54321, which every miIO device answers |
| Channels | `datagram` (requests and the hello; broadcast when the gateway sends it), `mdns` (model names from `_miio._udp` instance names) |

## Differences from Home Assistant

- **The token is typed in.** Home Assistant can log in to the Xiaomi cloud
  (`micloud` 0.5) to read the tokens of the account's devices. This mini
  program does not take the user's Xiaomi password; the user enters the token
  (32 hexadecimal digits). It is stored with the OpenIoTHub account under the
  device record (`link.config.device(<record>).set('token', …)`), so other
  phones of the account have it too.
- **Gateways** (`lumi.gateway.*`, `lumi.acpartner.*`) with their sub-devices,
  humidifiers, fans, air fresheners, air monitors and the eyecare and moon
  lights are not mapped to entities yet; they can still be driven with the
  raw miIO / MIoT commands on the device page.
- **Polling** every 15 s while the page is open (Home Assistant: 30 s in the
  background). Nothing runs when the mini program is closed.
- HA's extra services (`xiaomi_miio.fan_reset_filter`, `vacuum_clean_zone`,
  `vacuum_goto`, `vacuum_remote_control_*`, …) are not offered; `send_command`
  of the vacuum and the raw commands cover them.
