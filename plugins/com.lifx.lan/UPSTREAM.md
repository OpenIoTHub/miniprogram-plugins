# Upstream

This mini program is written after the Home Assistant integration `lifx` (LIFX).
No code of Home Assistant is copied: the protocol is rewritten in JavaScript after the
integration and the libraries it pins below. Update this file when you follow a newer
Home Assistant or library version.

| | |
| --- | --- |
| Home Assistant | [home-assistant/core](https://github.com/home-assistant/core) at `64337aea90fb2c2bf541bc2854882e7b0017b3fe` |
| Integration | [`homeassistant/components/lifx`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/lifx) |
| Documentation | <https://www.home-assistant.io/integrations/lifx> |
| Code owners | @Djelibeybi |
| Integration type | device |
| IoT class | local_polling |
| Quality scale | platinum |
| Categories | lighting.bulbs_lamps |
| Connectivity | network |
| Lane, family | mdns_udp, lifx (ha-device-classes.json) |

## Libraries

| Library | Version | |
| --- | --- | --- |
| `lifx-async` | `8.0.1` | [PyPI](https://pypi.org/project/lifx-async/8.0.1/) |

## Discovery

Two rules: `match.zeroconf` `_lifx._udp` from the manifest, and `match.broadcast` with a tagged
`GetService` (type 2) to `255.255.255.255:56700`, source `OIH1` (`0x3148494f`; a non-zero source
makes the lights answer by unicast). Lights answer with `StateService`; the frame's target is the
serial (the MAC). The mini program sends its own `GetService` over the link (*Search the network*)
and finds a saved light again by its serial when its address changed. `match.openWith` lists it
for a UDP mapping of port 56700.

### DHCP

Home Assistant also recognises these devices when they ask for an address. The gateways do not
watch DHCP, so these matchers are only a reference (a host name or MAC prefix to look for):

- macaddress=`D073D5*`
- registered_devices=`true`

### HomeKit

Home Assistant hands HomeKit accessories (`_hap._tcp`, `_hap._udp`) to this integration when their
`md` TXT value is one of these models, or starts with one and a space or `-`:

`LIFX A19`, `LIFX A21`, `LIFX Beam`, `LIFX BR30`, `LIFX Candle`, `LIFX Ceiling`, `LIFX Clean`, `LIFX Color`, `LIFX Colour`, `LIFX DLCOL`, `LIFX Dlight`, `LIFX DLWW`, `LIFX Downlight`, `LIFX Filament`, `LIFX GU10`, `LIFX Indoor Neon`, `LIFX Lightstrip`, `LIFX Luna`, `LIFX Mini`, `LIFX Mirror`, `LIFX Neon`, `LIFX Nightvision`, `LIFX PAR38`, `LIFX Path`, `LIFX Permanent Outdoor`, `LIFX Pls`, `LIFX Plus`, `LIFX Round`, `LIFX Spot`, `LIFX Square`, `LIFX String`, `LIFX Tile`, `LIFX Tube`, `LIFX White`, `LIFX Z`

To claim them, add rules such as `{"type": "_hap._tcp", "txt": {"md": "<model>*"}}` to `match.zeroconf`.

## Protocol

`libs/protocols/lifx` (shared library), after LIFX's public LAN protocol documentation
(<https://lan.developer.lifx.com>) and the product list (`products.json`), and the integration's
`light.py`, `util.py`, `coordinator.py`. The pinned library is `lifx-async` 8.0.1; it was only used
to compare behaviour.

- The 36-byte header with a random non-zero source per launch and a sequence per request;
  `Get…` messages ask for the answer (`res_required`), `Set…` messages for the acknowledgement
  (`ack_required`) and are sent again until it comes.
- `GetService`, `GetVersion`, `GetHostFirmware`, `LightGet` (`LightState`: HSBK, power, label),
  `GetWifiInfo` (signal → dBm as Home Assistant rounds it), `LightSetColor`, `LightSetPower`
  with the transition in ms.
- Colour modes `color_temp` and `hs` for colour lights (`hs` when the saturation is above 0),
  `color_temp` or `brightness` for white ones; a turn-on's colour follows `parse_hsbk_changes`
  (a hue brings 3500 K, a colour temperature clears the saturation); a light that is off gets its
  colour at once and fades on with the power.
- The state is read every 10 s, the signal every minute.

Differences:

- Product capabilities: a short table of the white-only products and their colour temperature
  ranges, and the switches; every other LIFX product is taken as a colour light of 1500 (older
  ones 2500) to 9000 K. Multizone strips, matrices (Tile, Candle) and Ceiling are driven as one
  colour.
- Not done: LIFX Switch relays (Home Assistant makes no lights of them either), the software and
  firmware effects (pulse, colour loop, move, morph, flame, themes), HEV clean cycles, infrared,
  the buttons and the diagnostics.
