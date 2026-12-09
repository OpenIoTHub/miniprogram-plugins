# Upstream

This mini program is written after the Home Assistant integration `wiz` (WiZ).
No code of Home Assistant is copied: the protocol is rewritten in JavaScript after the
integration and the libraries it pins below. Update this file when you follow a newer
Home Assistant or library version.

| | |
| --- | --- |
| Home Assistant | [home-assistant/core](https://github.com/home-assistant/core) at `64337aea90fb2c2bf541bc2854882e7b0017b3fe` |
| Integration | [`homeassistant/components/wiz`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/wiz) |
| Documentation | <https://www.home-assistant.io/integrations/wiz> |
| Code owners | @sbidy, @arturpragacz |
| Integration type | device |
| IoT class | local_push |
| Quality scale | — |
| Categories | lighting.bulbs_lamps, plugs_switches |
| Connectivity | network |
| Lane, family | dhcp_hint, wiz (ha-device-classes.json) |

## Libraries

| Library | Version | |
| --- | --- | --- |
| `pywizlight` | `0.6.7` | [PyPI](https://pypi.org/project/pywizlight/0.6.7/) |

## Discovery

`match.broadcast` holds the probe of pywizlight's `discovery.py`: the `registration` message
(`{"method":"registration","params":{"phoneMac":"AAAAAAAAAAAA","register":false,"phoneIp":"1.2.3.4","id":"1"}}`)
to `255.255.255.255:38899`. Devices answer from port 38899 with their MAC. The mini program sends
the same probe over the link (*Search the network*) and finds a saved device again by its MAC when
its address changed. `match.openWith` lists it for a UDP mapping of port 38899.

### DHCP

Home Assistant also recognises these devices when they ask for an address. The gateways do not
watch DHCP, so these matchers are only a reference: macaddress `A8BB50*`, `D8A011*`, `444F8E*`,
`6C2990*`, hostname `wiz_*`.

## Protocol

`libs/protocols/wiz` (shared library), after pywizlight 0.6.7 (`bulb.py`, `bulblibrary.py`,
`scenes.py`, `discovery.py`) and the integration's `light.py`, `switch.py`, `sensor.py`:

- `getSystemConfig` gives the module name; its second part says the class (`RGB`, `TW`, `SOCKET`,
  otherwise dimmable white). `getModelConfig` (`cctRange`, `nowc`) and `getUserConfig`
  (`extRange`, `whiteRange`) give the colour temperature range and the number of white channels
  when the firmware answers them; otherwise 2200–6500 K (RGB) or 2700–6500 K, and the second
  entry of `drvConf`.
- `getPilot` is read every 10 s and after every command; `setPilot` carries `state`, `dimming`
  (10–100), `r g b c w`, `temp` or `sceneId`, like the integration's pilot builder.
- Colour modes, the order in which the colour mode is read from the state, the scene names and
  the scenes of tunable and dimmable white bulbs are those of the integration and pywizlight.

Differences:

- Home Assistant is `local_push`: pywizlight registers with the bulb, which then sends
  `syncPilot` to UDP port 38900 of the client. The link's datagram socket has a port the system
  picks, so the mini program polls instead.
- Not done: the fan of fan lamps (`FANDIMS`), the effect speed and the dual-head ratio (number
  entities), the occupancy sensor of the PIR remote.
