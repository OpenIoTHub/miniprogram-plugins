# Upstream

This mini program is written after the Home Assistant integration `flux_led` (Magic Home).
No code of Home Assistant is copied: the protocol is rewritten in JavaScript after the
integration and the libraries it pins below. Update this file when you follow a newer
Home Assistant or library version.

| | |
| --- | --- |
| Home Assistant | [home-assistant/core](https://github.com/home-assistant/core) at `64337aea90fb2c2bf541bc2854882e7b0017b3fe` |
| Integration | [`homeassistant/components/flux_led`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/flux_led) |
| Documentation | <https://www.home-assistant.io/integrations/flux_led> |
| Code owners | @icemanch |
| Integration type | hub (the default) |
| IoT class | local_push |
| Quality scale | — |
| Categories | lighting.led_strips_controllers, lighting.bulbs_lamps |
| Connectivity | network |
| Lane, family | dhcp_hint, flux_led (ha-device-classes.json) |

## Libraries

| Library | Version | |
| --- | --- | --- |
| `flux-led` | `1.2.0` | [PyPI](https://pypi.org/project/flux-led/1.2.0/) |

## Discovery

`match.broadcast` holds the probe of flux_led's `scanner.py`: the text `HF-A11ASSISTHREAD` to
`255.255.255.255:48899`. Devices answer from port 48899 with `ip,MAC,model`; the mini program
reads the MAC and model from that answer (`ha.payload`), sends the same probe over the link
(*Search the network*, or to one address to learn its MAC) and finds a saved device again by its
MAC when its address changed. `match.openWith` lists it for a TCP mapping of port 5577.

### DHCP

Home Assistant also recognises these devices when they ask for an address. The gateways do not
watch DHCP, so these matchers are only a reference (a host name or MAC prefix to look for):

- registered_devices=`true`
- hostname=`[ba][lk]*`, macaddress=`18B905*`
- hostname=`[ba][lk]*`, macaddress=`249494*`
- hostname=`[ba][lk]*`, macaddress=`7CB94C*`
- hostname=`[hba][flk]*`, macaddress=`ACCF23*`
- hostname=`[ba][lk]*`, macaddress=`B4E842*`
- hostname=`[hba][flk]*`, macaddress=`F0FE6B*`
- hostname=`lwip*`, macaddress=`8CCE4E*`
- hostname=`hf-lpb100-zj*`
- hostname=`zengge_[0-9a-f][0-9a-f]_*`
- hostname=`zengge`
- hostname=`sta*`, macaddress=`C82E47*`

## Protocol

`libs/protocols/fluxled` (shared library), after flux_led 1.2.0 (`protocol.py`, `models_db.py`,
`pattern.py`, `scanner.py`) and the integration's `light.py`, `util.py`, `const.py`:

- One TCP connection to port 5577 per device; every command ends with the low byte of the sum of
  its bytes. State request `81 8a 8b`, the 14-byte answer `81 model power pattern mode delay r g b
  warm version cool …`; power `71 23|24 0f`; levels `31 r g b warm [cool] mode 0f` (8 or 9 bytes,
  write mode `00` all, `f0` colours, `0f` whites); built-in effects `61 pattern delay 0f`.
- Colour modes per model, the order of the turn-on cases (effect, colour temperature, rgb, rgbw,
  rgbww, white, brightness of the current mode), the minimum brightness of 1 and the effect names
  follow the integration and flux_led. The state is read every 10 s (Home Assistant: 5 s) and
  after every command; state messages the device pushes on its own are applied too.

Differences:

- The model table holds the common models (`0x03`, `0x04`, `0x06`, `0x07`, `0x08`, `0x0e`, `0x21`,
  `0x25`, `0x33`, `0x35`, `0x41`, `0x44`, `0x52`, `0x62`, `0x93`, `0x97`); an unknown model is
  treated as an RGBW controller with the 8-byte levels command. flux_led's per-version protocol
  variants (the `0x38` effect command with brightness, addressable strips `0xa1`–`0xa9`, the
  original `56 … aa` protocol, configurable wiring of `0x25`, music and custom effects, timers,
  remote pairing) are not done.
- The colour temperature of the white channels is 2700–6500 K split linearly between warm and
  cool, as flux_led does for most models.
