# Upstream

This mini program is written after the Home Assistant integration `gree` (Gree Climate).
No code of Home Assistant is copied: the protocol is rewritten in JavaScript after the
integration and the libraries it pins below. Update this file when you follow a newer
Home Assistant or library version.

| | |
| --- | --- |
| Home Assistant | [home-assistant/core](https://github.com/home-assistant/core) at `64337aea90fb2c2bf541bc2854882e7b0017b3fe` |
| Integration | [`homeassistant/components/gree`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/gree) |
| Documentation | <https://www.home-assistant.io/integrations/gree> |
| Code owners | @cmroche |
| Integration type | hub (the default) |
| IoT class | local_polling |
| Quality scale | bronze |
| Categories | climate.heat_pumps_air_conditioning |
| Connectivity | network |
| Lane, family | dhcp_hint, gree (ha-device-classes.json) |

## Libraries

| Library | Version | |
| --- | --- | --- |
| `greeclimate` | `4.3.1` | [PyPI](https://pypi.org/project/greeclimate/4.3.1/) |

## Discovery

`match.broadcast` holds greeclimate's scan probe (`discovery.py`): the JSON `{"t":"scan"}` to
`255.255.255.255:7000` (greeclimate writes it with a space after the colons; the devices read
both). Devices answer from port 7000 with an encrypted `pack` that names the MAC, the name, the
brand, the model and the firmware. The mini program sends the same probe over the link
(*Search the network*), decrypts a launch's `ha.payload` the same way, and finds a saved device
again by its MAC when its address changed. A device can also be opened by its address (a unicast
scan). `match.openWith` lists it for a UDP mapping of port 7000.

### DHCP

Home Assistant also recognises these devices when they ask for an address. The gateways do not
watch DHCP, so these matchers are only a reference (a host name or MAC prefix to look for):

- macaddress=`0447CA*`
- macaddress=`502CC6*`
- macaddress=`580D0D*`
- macaddress=`7CB8E6*`
- macaddress=`9424B8*`
- macaddress=`C03937*`
- macaddress=`F4911E*`

## Protocol

`libs/protocols/gree` (shared library), after greeclimate 4.3.1 (`cipher.py`, `network.py`,
`device.py`, `discovery.py`, `deviceinfo.py`) and the integration's `climate.py`, `switch.py`,
`coordinator.py`:

- Packs are AES-128-ECB with PKCS#7 (cipher 1) or AES-128-GCM with greeclimate's nonce and
  associated data (cipher 2). Binding tries cipher 1 and then cipher 2; the device key and the
  cipher are kept in `link.config.device(<record id>)` under `gree` (`{ key, cipher }`) once the
  device is in *My devices*, otherwise for the launch only. A stored key that stops working is
  bound again once.
- The state is read every 60 s (the integration's update interval) and after every command;
  the columns, the Fahrenheit table, the TemSen offset of 40 and the property encodings (quiet
  as 2, sleep as SwhSlp and SlpMod, SetTem with TemRec and TemUn) are greeclimate's.
- Entities are the integration's: the climate entity with hvac modes, target temperature
  (step 1, 8–30 °C or 46–86 °F), six fan speeds, the presets eco, away, boost, none and sleep,
  vertical and horizontal swing, and the switches Panel light, Quiet, Fresh air, XFan and Health
  mode.

Differences:

- Home Assistant pushes no updates for these devices either; nothing is lost by polling.
- The Health mode switch is shown from the start (Home Assistant adds it disabled).
- Not done: the outside temperature and humidity properties of newer models (the integration
  does not read them either) and the sub-units of VRF gateways (`subCnt`).
