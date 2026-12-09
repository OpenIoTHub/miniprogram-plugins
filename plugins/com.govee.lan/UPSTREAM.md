# Upstream

This mini program is written after the Home Assistant integration `govee_light_local` (Govee lights local).
No code of Home Assistant is copied: the protocol is rewritten in JavaScript after the
integration and the libraries it pins below. Update this file when you follow a newer
Home Assistant or library version.

| | |
| --- | --- |
| Home Assistant | [home-assistant/core](https://github.com/home-assistant/core) at `64337aea90fb2c2bf541bc2854882e7b0017b3fe` |
| Integration | [`homeassistant/components/govee_light_local`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/govee_light_local) |
| Documentation | <https://www.home-assistant.io/integrations/govee_light_local> |
| Code owners | @Galorhallen |
| Integration type | hub (the default) |
| IoT class | local_push |
| Quality scale | — |
| Categories | lighting |
| Connectivity | network |
| Lane, family | manual_ip, govee_local (ha-device-classes.json) |

## Libraries

| Library | Version | |
| --- | --- | --- |
| `govee-local-api` | `3.3.1` | [PyPI](https://pypi.org/project/govee-local-api/3.3.1/) |

## Discovery

`match.broadcast` sends the LAN API scan `{"msg":{"cmd":"scan","data":{"account_topic":"reserve"}}}`
to the multicast group `239.255.255.250` port 4001, as the integration does every 60 s. Govee
lights send their answer to port **4002** of the asker, not to the port it asked from, so neither
the app's probe nor the mini program receives it while the link's datagram channel cannot be
opened on local port 4002 (see the task document B7, external requirements). The mini program
asks for that port (`link.datagram({ port: 4002 })`) and takes the channel's `port` as the sign
it got it. Until then lights are added by address, from a record, from a UDP mapping of port 4003
(`match.openWith`) or typed in.

## Protocol

`libs/protocols/govee` (shared library), after Govee's public LAN API documentation and the
integration's `light.py` and `coordinator.py`. The pinned library is `govee-local-api` 3.3.1; it
was only used to compare behaviour.

- `scan` (multicast to 4001), `devStatus`, `turn`, `brightness` (1–100) and `colorwc` (an RGB
  colour with `colorTemInKelvin` 0, or a colour temperature with black) to port 4003 of a light.
- Colour modes `rgb` and `color_temp` (2000–9000 K, the default range of the library); the colour
  mode is `color_temp` while the light reports a colour temperature above 0. Brightness is
  `percent / 100 × 255` rounded down, as Home Assistant reports it.
- A turn-on sends the power first when the light is off, then brightness, then the colour or the
  colour temperature; an `hs_color` is sent as RGB.
- The status is read every 30 s and 300 ms after each command; a light that misses a status read
  is unavailable until the next answer.
- While no answers can arrive, the state shown is the one the mini program last set, and the light
  entity has `assumed_state: true`.

Differences:

- The per-model capability table of the library (lights without colour or colour temperature,
  other ranges) is not taken over: every light gets RGB and 2000–9000 K.
- Not done: scenes (`ptReal` packets), segments, music mode, the 60 s rediscovery and changing
  the address of a light that moved.
