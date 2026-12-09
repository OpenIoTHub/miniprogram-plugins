# Upstream

This mini program is written after the Home Assistant integration `broadlink` (Broadlink).
No code of Home Assistant is copied: the protocol is rewritten in JavaScript after the
integration and the libraries it pins below. Update this file when you follow a newer
Home Assistant or library version.

| | |
| --- | --- |
| Home Assistant | [home-assistant/core](https://github.com/home-assistant/core) at `64337aea90fb2c2bf541bc2854882e7b0017b3fe` |
| Integration | [`homeassistant/components/broadlink`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/broadlink) |
| Documentation | <https://www.home-assistant.io/integrations/broadlink> |
| Code owners | @danielhiversen, @felipediel, @L-I-Am, @DAB-LABS |
| Integration type | device |
| IoT class | local_polling |
| Quality scale | — |
| Categories | buttons_remotes, plugs_switches |
| Connectivity | infrared, network, rf |
| Lane, family | dhcp_hint, broadlink (ha-device-classes.json) |

## Libraries

| Library | Version | |
| --- | --- | --- |
| `broadlink-async` | `1.4.1` | [PyPI](https://pypi.org/project/broadlink-async/1.4.1/) |

## Discovery

`match.broadcast` holds broadlink-async's hello (`device.py`, `_hello_packet`): 0x30 bytes to
`255.255.255.255:80` with the date at 0x08–0x13, the address answers go to at 0x18–0x1d and
`0x26 = 6`. A declaration is fixed, so its hello carries 2026-01-01 00:00 UTC and 0.0.0.0:0 (the
device answers the sender, as it does when broadlink-async binds no local address); the checksum
is computed for those bytes. The mini program sends the same hello with the current date over the
link (*Search the network*), reads a launch's `ha.payload` as a hello answer, and finds a saved
device again by its MAC when its address changed. A device can also be opened by its address (a
unicast hello). `match.openWith` lists it for a UDP mapping of port 80.

### DHCP

Home Assistant also recognises these devices when they ask for an address. The gateways do not
watch DHCP, so these matchers are only a reference (a host name or MAC prefix to look for):

- registered_devices=`true`
- macaddress=`34EA34*`
- macaddress=`24DFA7*`
- macaddress=`A043B0*`
- macaddress=`B4430D*`
- macaddress=`C8F742*`
- macaddress=`E81656*`
- macaddress=`E87072*`
- macaddress=`EC0BAE*`
- macaddress=`780F77*`

## Protocol

`libs/protocols/broadlink` (shared library), after broadlink-async 1.4.1 (`device.py`,
`remote.py`, `switch.py`, `sensor.py`, `exceptions.py`, the product table in `__init__.py`) and
the integration's `device.py`, `updater.py`, `remote.py`, `switch.py`, `sensor.py`:

- Authentication (0x65) with the initial key, then frames encrypted with the session key; resent
  every second for 10 s and matched by counter; a session the device ended (-2, -7, -4012) is
  authenticated again once. A locked device is reported as such (unlock it in the Broadlink app).
- Families: RM mini 3, RM pro, RM mini 3 (new firmware), RM4 mini, RM4 pro, RM5 plus; SP1, SP2,
  SP2S, SP3, SP3S, SP4, SP4B; A1. The product ids are broadlink-async's.
- Learning: infrared with `enter_learning` and `check_data` every 0.5 s for 30 s; radio on pro
  models with the frequency sweep, `check_frequency`, `find_rf_packet` and `check_data`.
- Codes are stored like the integration's storage (`{ remote: { command: code | [codes] } }`,
  base64), in the plugin config under `codes.<mac>`, so they follow the account to other phones;
  a list of codes is sent one per press, in turn, as the integration's toggle commands.
- Polling: one minute (the integration's update interval), the A1 every 10 s; a device is shown
  unavailable after three missed updates, like the integration.

Differences:

- Home Assistant has a `remote` entity with `learn_command`, `send_command` and
  `delete_command`; the entities library has no remote platform, so every stored command is a
  button entity under a store device named after the remote, and learning and deleting are on the
  page.
- broadlink-async realigns some RF captures of RM4 models (`realign_rf_packet`); codes are kept
  as the device gives them.
- Not done: MP1 power strips, LB bulbs, the Hysen thermostat, Dooya curtains, the S1C alarm kit,
  the A2 purifier, the BG1 socket and the switch entities the integration builds from YAML
  `command_on`/`command_off` codes.
- Config values are at most 32 KiB, so one device keeps some dozens of infrared codes (fewer
  radio codes); the page reports the error when a library grows past it.
