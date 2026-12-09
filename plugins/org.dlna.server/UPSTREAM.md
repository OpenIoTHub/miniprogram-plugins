# Upstream

This mini program is written after the Home Assistant integration `dlna_dms` (DLNA Digital Media Server).
No code of Home Assistant is copied: the protocol is rewritten in JavaScript after the
integration and the libraries it pins below. Update this file when you follow a newer
Home Assistant or library version.

| | |
| --- | --- |
| Home Assistant | [home-assistant/core](https://github.com/home-assistant/core) at `64337aea90fb2c2bf541bc2854882e7b0017b3fe` |
| Integration | [`homeassistant/components/dlna_dms`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/dlna_dms) |
| Documentation | <https://www.home-assistant.io/integrations/dlna_dms> |
| Code owners | @chishm |
| Integration type | service |
| IoT class | local_polling |
| Quality scale | — |
| Categories | media_entertainment, computers_network.nas_servers |
| Connectivity | network |
| Lane, family | ssdp, — (ha-device-classes.json) |

## Libraries

| Library | Version | |
| --- | --- | --- |
| `async-upnp-client` | `0.49.1` | [PyPI](https://pypi.org/project/async-upnp-client/0.49.1/) |

## Discovery

`npm run new -- --from-ha` took these rules into `oih.plugin.json` from the manifest:

- `match.ssdp`: 4 rules

`permissions.network` starts as `tcp`, `datagram`: adjust it to what the protocol uses.

## How it follows

- The protocol is `libs/protocols/upnp` (`dms.js`), after the DMS profile of
  async-upnp-client 0.49.1: ContentDirectory Browse (direct children and metadata) with
  `+dc:title` when the server can sort by it, Search with `dc:title contains`.
- `dlna_dms` is a media source of Home Assistant; here the library is a page of its own.
  Playing an item on a renderer finds renderers with an SSDP search through the link
  (multicast on the gateway) and uses the renderer profile (`dmr.js`).
- Not done: thumbnails (the server's URLs are not reachable from the container behind a
  gateway), the `media-source://` identifiers of Home Assistant.
