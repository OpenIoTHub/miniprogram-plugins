# Upstream

This mini program is written after the Home Assistant integration `sonos` (Sonos).
No code of Home Assistant is copied: the protocol is rewritten in JavaScript after the
integration and the libraries it pins below. Update this file when you follow a newer
Home Assistant or library version.

| | |
| --- | --- |
| Home Assistant | [home-assistant/core](https://github.com/home-assistant/core) at `64337aea90fb2c2bf541bc2854882e7b0017b3fe` |
| Integration | [`homeassistant/components/sonos`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/sonos) |
| Documentation | <https://www.home-assistant.io/integrations/sonos> |
| Code owners | @peterager, @jjlawren |
| Integration type | hub |
| IoT class | local_push |
| Quality scale | bronze |
| Categories | media_entertainment.speakers_audio |
| Connectivity | network |
| Lane, family | mdns_tcp, sonos (ha-device-classes.json) |

## Libraries

| Library | Version | |
| --- | --- | --- |
| `defusedxml` | `0.7.1` | [PyPI](https://pypi.org/project/defusedxml/0.7.1/) |
| `soco` | `0.32.5` | [PyPI](https://pypi.org/project/soco/0.32.5/) |
| `sonos-websocket` | `0.2.0` | [PyPI](https://pypi.org/project/sonos-websocket/0.2.0/) |

## Discovery

`npm run new -- --from-ha` took these rules into `oih.plugin.json` from the manifest:

- `match.zeroconf`: 1 rule
- `match.ssdp`: 1 rule

`permissions.network` starts as `tcp`, `datagram`, `mdns`: adjust it to what the protocol uses.

## How it follows

- `utils/sonos.js`, over `libs/protocols/upnp`, after soco 0.32.5 and the integration:
  the fixed control URLs on port 1400, ZoneGroupTopology `GetZoneGroupState` for the
  groups (invisible members and bridges left out), one media_player per visible speaker
  with the transport of its group's coordinator and its own volume, soco's names of
  PlayMode for shuffle and repeat, the favorites of ContentDirectory `FV:2` as sources
  (containers go through the queue as soco's `add_to_queue`), Line-in and TV when the
  description has AudioIn or HTControl, bass, treble and loudness of RenderingControl.
- Grouping: one select per speaker; joining sets `x-rincon:<coordinator>`, leaving is
  `BecomeCoordinatorOfStandaloneGroup` (soco's `join` and `unjoin`).
- Events: the integration subscribes with GENA. A mini program cannot receive NOTIFY,
  so the household is polled every 4 s, the topology every 8th round.
- `_sonos._tcp` gives port 1443 (the WebSocket API of `sonos-websocket`, not used);
  port 1400 is declared in `permissions.ports`.
- Not done: alarms, the night sound and speech enhancement switches of soundbars,
  announcements (`sonos-websocket`), Plex and Spotify, the media browser and statistics.
