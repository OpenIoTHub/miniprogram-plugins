# Upstream

This mini program is written after the Home Assistant integration `midea` (Midea).
No code of Home Assistant is copied: the protocol is rewritten in JavaScript after the
integration and the libraries it pins below. Update this file when you follow a newer
Home Assistant or library version.

| | |
| --- | --- |
| Home Assistant | [home-assistant/core](https://github.com/home-assistant/core) at `64337aea90fb2c2bf541bc2854882e7b0017b3fe` |
| Integration | [`homeassistant/components/midea`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/midea) |
| Documentation | <https://www.home-assistant.io/integrations/midea> |
| Code owners | @chemelli74, @rokam |
| Integration type | device |
| IoT class | local_polling |
| Quality scale | platinum |
| Categories | climate.heat_pumps_air_conditioning, appliances_cleaning, climate.water_heaters |
| Connectivity | network |
| Lane, family | dhcp_hint, midea (ha-device-classes.json) |

## Libraries

| Library | Version | |
| --- | --- | --- |
| `midea-local` | `15.4.0` | [PyPI](https://pypi.org/project/midea-local/15.4.0/) |

## Discovery

`match.broadcast` holds midea-local's discovery packet (`discover.py`, `BROADCAST_MSG`, 72 bytes)
to `255.255.255.255` on both ports midea-local sends it to, 6445 and 20086. Appliances answer with
an encrypted 5a5a packet (protocol 2) or the same inside an 8370 frame (protocol 3) that names the
device id, the TCP port (6444), the serial number, the model, the Wi-Fi name with the appliance
type and the MAC. The mini program sends the same packets over the link (*Search the network*),
reads a launch's `ha.payload` the same way, and finds a saved appliance again by its device id
when its address changed. An appliance can also be opened by its address (a unicast discovery).
`match.openWith` lists it for a TCP mapping of port 6444 (the address is then asked by unicast
discovery, which needs the gateway's datagram channel).

### DHCP

Home Assistant also recognises these devices when they ask for an address. The gateways do not
watch DHCP, so these matchers are only a reference (a host name or MAC prefix to look for):

- registered_devices=`true`

## Protocol

`libs/protocols/midea` (shared library), after midea-local 15.4.0 (`discover.py`, `security.py`,
`packet_builder.py`, `message.py`, `crc8.py`, `device.py`, `devices/ac`, `devices/a1`) and the
integration's `climate.py`, `switch.py`, `sensor.py`, `select.py`, `humidifier.py`:

- 5a5a packets with AES-128-ECB under the fixed key and the md5 signature, the 10 s heartbeat
  and socket timeout, the query of the protocol version (0xA0) after connecting.
- Protocol 3: the handshake with the token and the key, then 8370 frames (AES-256-CBC with the
  session key, SHA-256 signatures, random padding). The token and key come from the Midea cloud
  and are typed in once: there is no cloud login. They are kept in
  `link.config.device(<record id>)` under `midea` (`{ token, key }`) once the appliance is in
  *My devices*, otherwise for the launch only.
- Air conditioners (0xAC): the status query (0x41), the general set (0x40) with midea-local's
  rules (one preset at a time, a mode turns the unit on and clears dry, leaving dry sets the fan
  to auto), the C0 status and the A1 notification. Entities as the integration's: the climate
  entity (16–30 °C in half degrees, six fan speeds, four swing modes, the presets none, comfort,
  eco, boost, sleep, away), the outdoor temperature, the prompt tone and anion switches.
- Dehumidifiers (0xA1): the status query, the set (0x48) and the status body; modes and fan
  speeds as midea-local names them.
- The status is read every 30 s and after every command; notifications are applied when they
  arrive.

Differences:

- Home Assistant shows the dehumidifier as a `humidifier` entity; the entities library has no
  humidifier platform, so it is a power switch, mode and fan selects, a target humidity number,
  switches, sensors and a tank-full binary sensor.
- Air conditioners: not done are the capability query (B5: the real temperature range, the
  modes a unit has, half-degree steps), the new-protocol set (B0: display, breezeless, wind
  angles, self clean), the power and energy queries (C1), the fresh-air subprotocol and
  Fahrenheit display. The display switch is left out because the unit only offers a toggle.
- Not done: the other appliance types of midea-local (water heaters, fans, washers, …); the
  mini program lists them as not supported. Protocol 1 (XML) appliances are not handled.
