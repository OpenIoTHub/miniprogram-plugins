# Upstream

This mini program is written after the Home Assistant integration `homekit_controller` (HomeKit Device).
No code of Home Assistant is copied: the protocol is rewritten in JavaScript after the
integration and the libraries it pins below. Update this file when you follow a newer
Home Assistant or library version.

| | |
| --- | --- |
| Home Assistant | [home-assistant/core](https://github.com/home-assistant/core) at `64337aea90fb2c2bf541bc2854882e7b0017b3fe` |
| Integration | [`homeassistant/components/homekit_controller`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/homekit_controller) |
| Documentation | <https://www.home-assistant.io/integrations/homekit_controller> |
| Code owners | @Jc2k, @bdraco |
| Integration type | device |
| IoT class | local_push |
| Quality scale | — |
| Categories | hubs_protocols |
| Connectivity | homekit |
| Lane, family | mdns_tcp, homekit_controller (ha-device-classes.json) |

## Libraries

| Library | Version | |
| --- | --- | --- |
| `aiohomekit` | `4.0.1` | [PyPI](https://pypi.org/project/aiohomekit/4.0.1/) |

## Discovery

`npm run new -- --from-ha` took the manifest's rules (`_hap._tcp`, `_hap._udp` and the
Apple BLE advertisement). Only `_hap._tcp` is kept: Thread accessories (`_hap._udp`)
and Bluetooth HomeKit are outside this mini program.

`permissions.network` is `tcp` (the HAP sessions through the link) and `mdns` (the
list of accessories, and finding a paired accessory again by its pairing id after its
address changed).

## What is followed

The protocol is `libs/protocols/hap` (its README), after `aiohomekit` 4.0.1: TXT
records as `zeroconf.py` reads them, Pair Setup M1–M6 and Pair Verify M1–M4
(`protocol/__init__.py`), the encrypted HTTP session with `EVENT/1.0`
(`controller/ip/connection.py`), the requests of `controller/ip/pairing.py`
(`/accessories`, `/characteristics` GET and PUT, events, `/pairings` list, add and
remove), and the reconnect back-off (0.5 s up to 60 s). The entities follow the
integration's platform files (light, switch, climate, cover, lock, fan, sensor,
binary_sensor, select, number, button) as data in `libs/protocols/hap/entities.js`.

The flow follows `config_flow.py`: found accessories are listed with their state
(ready to pair, paired with another controller, paired here); pairing asks for the
setup code, refuses trivial codes unless the user insists, and offers Identify for an
accessory that is not paired. The controller identity (Ed25519 key and pairing id) is
in `link.config` under `identity`, one per account; each accessory is a device record
(hints `{ mdnsType, id, instance, host, port }`) with its pairing in
`link.config.device(id)` under `pairing`, in aiohomekit's field names. Removing the
pairing sends Remove Pairing to the accessory, then removes the record.

Not followed (yet):

- Thread (`_hap._udp`, CoAP) and Bluetooth accessories;
- security system, humidifier-dehumidifier, television and input sources, cameras and
  doorbells, stateless programmable switches (events), irrigation systems, slats,
  vendor characteristics (Eve, Ecobee, Aqara, ConnectSense, …);
- the `c#` change watch of aiohomekit (the database is read again on every connection
  instead), and BLE/IP transport switching;
- the HomeKit "pair with auth" (MFi) method is only asked for when `ff` says so; no
  software-authentication tokens;
- the diagnostics and the device triggers of the integration.
