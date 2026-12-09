# Upstream

This mini program is written after the Home Assistant integration `esphome` (ESPHome).
No code of Home Assistant is copied: the protocol is rewritten in JavaScript after the
integration and the libraries it pins below. Update this file when you follow a newer
Home Assistant or library version.

| | |
| --- | --- |
| Home Assistant | [home-assistant/core](https://github.com/home-assistant/core) at `64337aea90fb2c2bf541bc2854882e7b0017b3fe` |
| Integration | [`homeassistant/components/esphome`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/esphome) |
| Documentation | <https://www.home-assistant.io/integrations/esphome> |
| Code owners | @jesserockz, @kbx81, @bdraco, @arturpragacz |
| Integration type | device |
| IoT class | local_push |
| Quality scale | platinum |
| Categories | diy_makers.boards_hardware |
| Connectivity | esphome |
| Lane, family | mdns_tcp, esphome (ha-device-classes.json) |

## Libraries

| Library | Version | |
| --- | --- | --- |
| `aioesphomeapi` | `46.30.0` | [PyPI](https://pypi.org/project/aioesphomeapi/46.30.0/) |
| `esphome-dashboard-api` | `1.4.0` | [PyPI](https://pypi.org/project/esphome-dashboard-api/1.4.0/) |
| `bleak-esphome` | `4.0.0` | [PyPI](https://pypi.org/project/bleak-esphome/4.0.0/) |

## Discovery

`npm run new -- --from-ha` took these rules into `oih.plugin.json` from the manifest:

- `match.zeroconf`: 1 rule

`permissions.network` is `tcp` (the native API on port 6053 through the link) and `mdns`
(the list of devices and finding a device again after its address changed).

## What is followed

The protocol is `libs/protocols/esphome` (its README): the plaintext and Noise
framings, Hello with API 1.19, keepalive, the device info, the entities and their
states, and the commands of every platform, as in `aioesphomeapi` and the
integration's platform files. The flow follows `config_flow.py`: a found device is
added after one successful connection; when it wants encryption (TXT
`api_encryption`, or the device's answer) the key is asked for, and a refused key
asks again. The device record keeps the mDNS instance name, the address and the MAC
in its hints; the key is in `link.config.device(id)` under `psk`.

Not followed (yet):

- the dashboard (`esphome-dashboard-api`): no automatic key from an ESPHome
  dashboard, no firmware updates;
- the Bluetooth proxy (`bleak-esphome`): only the interface, `BluetoothProxy` of the
  library, for the Bluetooth task;
- voice assistant, Z-Wave proxy, serial proxy, infrared, camera images, logs,
  user-defined actions with arguments, Home Assistant states and actions requested
  by the device, setting the encryption key on the device (`apiEncryptionProvisionable`);
- the platforms libs/entities does not have (text, date, time, datetime, event,
  update, siren, alarm control panel, water heater) are shown read-only as sensors.

### DHCP

Home Assistant also recognises these devices when they ask for an address. The gateways do not
watch DHCP, so these matchers are only a reference (a host name or MAC prefix to look for):

- registered_devices=`true`

### MQTT

Devices announce themselves on these MQTT topics:

- `esphome/discover/#`
