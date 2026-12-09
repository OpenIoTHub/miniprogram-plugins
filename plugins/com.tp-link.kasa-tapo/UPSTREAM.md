# Upstream

This mini program is written after the Home Assistant integration `tplink` (TP-Link Smart Home).
No code of Home Assistant is copied: the protocol is rewritten in JavaScript after the
integration and the libraries it pins below. Update this file when you follow a newer
Home Assistant or library version.

| | |
| --- | --- |
| Home Assistant | [home-assistant/core](https://github.com/home-assistant/core) at `64337aea90fb2c2bf541bc2854882e7b0017b3fe` |
| Integration | [`homeassistant/components/tplink`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/tplink) |
| Documentation | <https://www.home-assistant.io/integrations/tplink> |
| Code owners | @rytilahti, @bdraco, @sdb9696 |
| Integration type | device |
| IoT class | local_polling |
| Quality scale | platinum |
| Categories | plugs_switches, lighting.bulbs_lamps, security_safety.cameras |
| Connectivity | network |
| Lane, family | dhcp_hint, tplink (ha-device-classes.json) |

## Libraries

| Library | Version | |
| --- | --- | --- |
| `python-kasa[speedups]` | `0.13.0` | [PyPI](https://pypi.org/project/python-kasa/0.13.0/) |

## Discovery

`match.broadcast` has the two probes python-kasa sends: the XOR-encrypted
`{"system":{"get_sysinfo":{}}}` to UDP 9999 (legacy Kasa devices answer with their sysinfo) and the
plain TDP probe `020000010000000000000000463cb5d3` to UDP 20002 (newer Kasa and Tapo devices
answer with a 16-byte header and JSON naming the device type and its transport:
`mgt_encrypt_schm` with `encrypt_type` KLAP or AES, `http_port`, `lv`, `is_support_https`).
The mini program reads the answer of the launch (`ha.payload`, `ha.port`), sends both probes over
the link itself (*Search the network*), and asks a single host both when it is opened from a
record or a mapping (`match.openWith`, TCP 9999 and 80).

### DHCP

Home Assistant also recognises these devices when they ask for an address. The gateways do not
watch DHCP, so these matchers are only a reference (a host name or MAC prefix to look for):

- registered_devices=`true`
- hostname=`e[sp]*`, macaddress=`3C52A1*`
- hostname=`e[sp]*`, macaddress=`54AF97*`
- hostname=`e[sp]*`, macaddress=`E848B8*`
- hostname=`e[sp]*`, macaddress=`1C61B4*`
- hostname=`e[sp]*`, macaddress=`003192*`
- hostname=`hs*`, macaddress=`B4B024*`
- hostname=`hs*`, macaddress=`9C5322*`
- hostname=`k[lps]*`, macaddress=`5091E3*`
- hostname=`p1*`, macaddress=`5091E3*`
- hostname=`k[lps]*`, macaddress=`9C5322*`
- hostname=`hs*`, macaddress=`1C3BF3*`
- hostname=`hs*`, macaddress=`50C7BF*`
- hostname=`hs*`, macaddress=`68FF7B*`
- hostname=`hs*`, macaddress=`98DAC4*`
- hostname=`hs*`, macaddress=`B09575*`
- hostname=`hs*`, macaddress=`C006C3*`
- hostname=`lb*`, macaddress=`1C3BF3*`
- hostname=`lb*`, macaddress=`50C7BF*`
- hostname=`lb*`, macaddress=`68FF7B*`
- hostname=`lb*`, macaddress=`98DAC4*`
- hostname=`lb*`, macaddress=`B09575*`
- hostname=`k[lps]*`, macaddress=`60A4B7*`
- hostname=`k[lps]*`, macaddress=`005F67*`
- hostname=`k[lps]*`, macaddress=`1027F5*`
- hostname=`k[lps]*`, macaddress=`B0A7B9*`
- hostname=`k[lps]*`, macaddress=`403F8C*`
- hostname=`k[lps]*`, macaddress=`C0C9E3*`
- hostname=`k[lps]*`, macaddress=`909A4A*`
- hostname=`k[lps]*`, macaddress=`E848B8*`
- hostname=`k[lps]*`, macaddress=`003192*`
- hostname=`k[lps]*`, macaddress=`1C3BF3*`
- hostname=`k[lps]*`, macaddress=`50C7BF*`
- hostname=`k[lps]*`, macaddress=`68FF7B*`
- hostname=`k[lps]*`, macaddress=`98DAC4*`
- hostname=`k[lps]*`, macaddress=`B09575*`
- hostname=`k[lps]*`, macaddress=`C006C3*`
- hostname=`k[lps]*`, macaddress=`6C5AB0*`
- hostname=`k[lps]*`, macaddress=`54AF97*`
- hostname=`l[59]*`, macaddress=`54AF97*`
- hostname=`k[lps]*`, macaddress=`AC15A2*`
- hostname=`k[lps]*`, macaddress=`788CB5*`
- hostname=`k[lps]*`, macaddress=`3460F9*`
- hostname=`k[lps]*`, macaddress=`1C61B4*`
- hostname=`l[59]*`, macaddress=`5CE931*`
- hostname=`l[59]*`, macaddress=`3C52A1*`
- hostname=`l[59]*`, macaddress=`5C628B*`
- hostname=`l[59]*`, macaddress=`14EBB6*`
- hostname=`tp*`, macaddress=`5C628B*`
- hostname=`p1*`, macaddress=`482254*`
- hostname=`s5*`, macaddress=`482254*`
- hostname=`p1*`, macaddress=`30DE4B*`
- hostname=`p1*`, macaddress=`3C52A1*`
- hostname=`tp*`, macaddress=`3C52A1*`
- hostname=`s5*`, macaddress=`3C52A1*`
- hostname=`h1*`, macaddress=`3C52A1*`
- hostname=`l9*`, macaddress=`A842A1*`
- hostname=`p1*`, macaddress=`A842A1*`
- hostname=`l9*`, macaddress=`3460F9*`
- hostname=`p1*`, macaddress=`3460F9*`
- hostname=`hs*`, macaddress=`704F57*`
- hostname=`k[lps]*`, macaddress=`74DA88*`
- hostname=`p1*`, macaddress=`74DA88*`
- hostname=`p3*`, macaddress=`788CB5*`
- hostname=`p1*`, macaddress=`CC32E5*`
- hostname=`k[lps]*`, macaddress=`CC32E5*`
- hostname=`hs*`, macaddress=`CC32E5*`
- hostname=`k[lps]*`, macaddress=`D80D17*`
- hostname=`k[lps]*`, macaddress=`D84732*`
- hostname=`p1*`, macaddress=`F0A731*`
- hostname=`l9*`, macaddress=`F0A731*`
- hostname=`ks2*`, macaddress=`F0A731*`
- hostname=`kh1*`, macaddress=`F0A731*`

## Protocol

`libs/protocols/tplink` (shared library), after the integration's `__init__.py`, `light.py`,
`switch.py`, `sensor.py` and the transports and device classes of `python-kasa` 0.13.0 (compared,
not copied). Cryptography is `libs/crypto` (MD5, SHA-1, SHA-256, AES-CBC, the link's random
source).

- **XOR** (legacy Kasa): autokey XOR with key 171; TCP 9999 with a 4-byte length per message, one
  request at a time on a kept connection.
- **KLAP** (newer Kasa firmware as IOT over KLAP, v1 with MD5; Tapo as SMART over KLAP, v2 with
  SHA-1 / SHA-256): `/app/handshake1` and `/app/handshake2`, the `TP_SESSIONID` cookie and its
  `TIMEOUT`, key, IV, sequence and signature derived with `lsk`, `iv`, `ldk`, AES-128-CBC messages
  signed with SHA-256 on `/app/request?seq=`. The account hash is tried with the user's account,
  the account with the Kasa setup password, the two default accounts and the blank account, as
  python-kasa does; a 403 makes a new handshake.
- **AES** (older Tapo firmware): a 1024-bit RSA key pair per launch (BigInt), the `handshake` with
  the PEM public key, the session key in PKCS#1 v1.5, `login_device` (`password` or, for login
  version 2, `password2`), then `securePassthrough` with `?token=`; a refused login is tried once
  with the Tapo default account.
- **IOT** protocol: `system.get_sysinfo`, `emeter.get_realtime` (or
  `smartlife.iot.common.emeter` for bulbs; W or mW), `system.set_relay_state` (with
  `context.child_ids` for a socket of a strip), `smartlife.iot.dimmer.set_brightness` and
  `set_dimmer_transition`, `smartlife.iot.smartbulb.lightingservice.transition_light_state` and
  `smartlife.iot.lightStrip.set_light_state` with `ignore_default` as python-kasa sets it. Device
  kinds and the colour temperature ranges of the bulbs come from python-kasa's tables.
- **SMART** protocol: `multipleRequest` of `component_nego`, `get_device_info` (base64 nickname),
  `get_energy_usage`, `get_child_device_list`; `set_device_info` and `control_child`; a device
  that does not batch gets the requests one by one. Requests carry `request_time_milis` and the
  launch's `terminal_uuid`.
- Entities as in Home Assistant: a switch per plug, wall switch and socket of a strip, a light per
  bulb, light strip and dimmer (with transition on Kasa ones), and sensors for the signal, the
  power, voltage, current and the consumption (total, today, this month) when the device has an
  energy meter. The state is read every 10 s and after every command.
- The TP-Link account is entered in the mini program when a device refuses the handshake, and is
  kept in the mini program's settings (`link.config` `credentials`).

Differences:

- Not done: devices that only speak HTTPS (`is_support_https`; KLAP over TLS and the SSL AES
  transport of cameras and the H200 hub), cameras, hubs and their sensors, robot vacuums, the
  encrypted discovery of python-kasa (RSA in the 20002 probe), light effects and presets, the
  turn-on behaviour, child lock, LED, schedules, firmware updates, cloud, and the per-module
  feature list of the SMART components beyond on/off, brightness, colour, colour temperature and
  energy.
