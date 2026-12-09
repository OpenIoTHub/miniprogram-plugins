# Upstream

This mini program is written after the Home Assistant integration `yeelight` (Yeelight).
No code of Home Assistant is copied: the protocol is rewritten in JavaScript after the
integration and the libraries it pins below. Update this file when you follow a newer
Home Assistant or library version.

| | |
| --- | --- |
| Home Assistant | [home-assistant/core](https://github.com/home-assistant/core) at `64337aea90fb2c2bf541bc2854882e7b0017b3fe` |
| Integration | [`homeassistant/components/yeelight`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/yeelight) |
| Documentation | <https://www.home-assistant.io/integrations/yeelight> |
| Code owners | @shenxn, @starkillerOG, @alexyao2015 |
| Integration type | device |
| IoT class | local_push |
| Quality scale | — |
| Categories | lighting.bulbs_lamps |
| Connectivity | network |
| Lane, family | mdns_udp, yeelight (ha-device-classes.json) |

## Libraries

| Library | Version | |
| --- | --- | --- |
| `yeelight` | `0.7.16` | [PyPI](https://pypi.org/project/yeelight/0.7.16/) |
| `async-upnp-client` | `0.49.1` | [PyPI](https://pypi.org/project/async-upnp-client/0.49.1/) |

## Discovery

`npm run new -- --from-ha` took these rules into `oih.plugin.json` from the manifest:

- `match.zeroconf`: 1 rule

`permissions.network` is `tcp` (the control connection) and `datagram` (the search); `mdns` is not used.

### DHCP

Home Assistant also recognises these devices when they ask for an address. The gateways do not
watch DHCP, so these matchers are only a reference (a host name or MAC prefix to look for):

- hostname=`yeelink-*`

### HomeKit

Home Assistant hands HomeKit accessories (`_hap._tcp`, `_hap._udp`) to this integration when their
`md` TXT value is one of these models, or starts with one and a space or `-`:

`YL*`

To claim them, add rules such as `{"type": "_hap._tcp", "txt": {"md": "<model>*"}}` to `match.zeroconf`.

## What this mini program follows

| | |
| --- | --- |
| Protocol | `utils/libs/protocols/yeelight` (this repository's `libs/protocols/yeelight` 1.0.0), written after the Yeelight WiFi Light Inter-Operation Specification and `yeelight` 0.7.16 (`yeelight/main.py`, `yeelight/aio.py`, `yeelight/flow.py`) |
| Entities | Home Assistant's `yeelight` `light.py` and `const.py` at `64337aea`: the properties read (`UPDATE_REQUEST_PROPERTIES`), the default transition (350 ms), the main light, the background light and the night light |
| Discovery | `match.zeroconf` `_miio._udp` named `yeelink-*` (from the manifest; it wins over the miIO mini program's rule with only the type) and `match.broadcast`: the search `M-SEARCH * HTTP/1.1`, `ST: wifi_bulb` to 239.255.255.250:1982 (`SSDP_TARGET`, `SSDP_ST`), whose answer the host hands over as `ha.payload` |

## Differences from Home Assistant

- **Effects** are colour flows of this mini program (`Color loop`, `Party`,
  `Pulse`, `Candle flicker`, `Sunrise`, `Sunset`) and `Stop`, not the effect
  list of the `yeelight` library; custom effects from a configuration are not
  offered.
- **Music mode** (`use_music_mode`: the lamp connects back to the host) is not
  used: the phone is not reachable from the lamp's network through a gateway.
- The night light is a switch (HA: a switch or a separate light,
  `nightlight_switch_type`); `save_on_change`, the `set_mode`, `start_flow`
  and `set_*_scene` services, and the HomeKit and DHCP matchers are not
  taken over.
- The lamp is read after every connection and every 60 s besides its pushes;
  nothing runs when the mini program is closed.
