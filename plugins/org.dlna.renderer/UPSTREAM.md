# Upstream

This mini program is written after the Home Assistant integration `dlna_dmr` (DLNA Digital Media Renderer).
No code of Home Assistant is copied: the protocol is rewritten in JavaScript after the
integration and the libraries it pins below. Update this file when you follow a newer
Home Assistant or library version.

| | |
| --- | --- |
| Home Assistant | [home-assistant/core](https://github.com/home-assistant/core) at `64337aea90fb2c2bf541bc2854882e7b0017b3fe` |
| Integration | [`homeassistant/components/dlna_dmr`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/dlna_dmr) |
| Documentation | <https://www.home-assistant.io/integrations/dlna_dmr> |
| Code owners | @chishm |
| Integration type | device |
| IoT class | local_push |
| Quality scale | — |
| Categories | media_entertainment |
| Connectivity | network |
| Lane, family | ssdp, — (ha-device-classes.json) |

## Libraries

| Library | Version | |
| --- | --- | --- |
| `async-upnp-client` | `0.49.1` | [PyPI](https://pypi.org/project/async-upnp-client/0.49.1/) |
| `getmac` | `0.9.6` | [PyPI](https://pypi.org/project/getmac/0.9.6/) |

## Discovery

`npm run new -- --from-ha` took these rules into `oih.plugin.json` from the manifest:

- `match.ssdp`: 3 rules

`permissions.network` starts as `tcp`, `datagram`: adjust it to what the protocol uses.

## How it follows

- The protocol is `libs/protocols/upnp` (`dmr.js`), written after the DMR profile of
  async-upnp-client 0.49.1: TransportState to media_player state, features from the SCPD
  and CurrentTransportActions, the volume range of the SCPD, presets as sound modes, and
  `dlna_dmr`'s order of play modes for shuffle and repeat.
- Events: `dlna_dmr` subscribes with GENA. A mini program cannot receive NOTIFY, so the
  page polls (every 2 s while playing, 5 s otherwise).
- Not done: media browsing of Home Assistant's media sources, `poll_availability`,
  the MAC address for wake-on-LAN (`getmac`).
