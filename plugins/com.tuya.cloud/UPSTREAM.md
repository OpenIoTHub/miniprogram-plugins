# Upstream

This mini program is written after the Home Assistant integration `tuya` (Tuya).
No code of Home Assistant is copied: the protocol is rewritten in JavaScript after the
integration and the libraries it pins below. Update this file when you follow a newer
Home Assistant or library version.

| | |
| --- | --- |
| Home Assistant | [home-assistant/core](https://github.com/home-assistant/core) at `64337aea90fb2c2bf541bc2854882e7b0017b3fe` |
| Integration | [`homeassistant/components/tuya`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/tuya) |
| Documentation | <https://www.home-assistant.io/integrations/tuya> |
| Code owners | @Tuya, @zlinoliver |
| Integration type | hub |
| IoT class | cloud_push |
| Quality scale | — |
| Categories | hubs_protocols.smart_home_hubs |
| Connectivity | cloud |
| Lane, family | cloud, tuya_cloud (ha-device-classes.json) |

## Libraries

| Library | Version | |
| --- | --- | --- |
| `tuya-device-handlers` | `2026.12.2` | [PyPI](https://pypi.org/project/tuya-device-handlers/2026.12.2/) |
| `tuya-device-sharing-sdk` | `0.2.15` | [PyPI](https://pypi.org/project/tuya-device-sharing-sdk/0.2.15/) |

## How it differs from the integration

Home Assistant signs in through `tuya-device-sharing-sdk`: the user scans a QR code with the
Smart Life app and the session belongs to Home Assistant's own client registration with Tuya.
That registration is not ours to use, so this mini program takes the route Tuya documents for
third parties instead: the user's own cloud project on the Tuya Developer Platform, its
Access ID and Access Secret, its data centre, and the app accounts linked to the project
(*Devices*, *Link App Account*). The project needs the IoT Core service authorised.

Home Assistant gets changes pushed over MQTT (`cloud_push`); this mini program reads the status
while it is open: every 60 seconds, 20 devices a request, and 2 seconds after a command.

What a device shows is made from its specification (the data points it takes and reports), as
the integration does from its category tables, but generically: `switch_led` with the
brightness, colour temperature, colour and `work_mode` points makes a light; `control` with the
percent points makes a cover; every other Boolean, Integer and Enum point becomes a switch,
number or select (a binary sensor or sensor when only reported), scaled by its `scale`.
Climate, fan and vacuum entities are not made yet: a thermostat shows its power, target
temperature, mode and temperature as separate entities.

Colour temperature: Tuya's documents only call the range "cool and warm"; like the integration,
the largest value is taken as the coldest, mapped to 2700–6500 K.

## API

Followed from Tuya's documentation, not from the Python libraries:

- [Request structure](https://developer.tuya.com/en/docs/iot/api-request?id=Ka4a8uuo1j4t4): the
  seven data centres and the headers.
- [Sign requests for cloud authorization](https://developer.tuya.com/en/docs/iot/new-singnature?id=Kbw0q34cs2e5g):
  `tests/tuya-cloud.test.mjs` checks both samples of that page.
- [Get token](https://developer.tuya.com/en/docs/cloud/6c1636a9bd?id=Ka7kjumkoa53v) and
  [refresh token](https://developer.tuya.com/en/docs/cloud/80bb968f1d?id=Ka7kjv3j8jgvr); a token
  the cloud calls expired (1010, 1011, 1012, 1400) is renewed once and the request repeated.
- `GET /v1.0/iot-01/associated-users/devices` (the linked accounts' devices, paged by
  `last_row_key`), `GET /v1.0/iot-03/devices/{id}/specification`,
  `GET /v1.0/iot-03/devices/status?device_ids=` (20 at most) and
  `POST /v1.0/iot-03/devices/{id}/commands` of
  [IoT Core](https://developer.tuya.com/en/docs/cloud/device-connection-service?id=Kb0b8geg6o761).
- [Global error codes](https://developer.tuya.com/en/docs/iot/error-code?id=K989ruxx88swc).
- The light points of the [standard instruction set of lights](https://developer.tuya.com/en/docs/iot/dj?id=K9i5ql3v98hn3).

The protocol lives in `libs/protocols/tuya-cloud`. It was tested only against a stand-in server
(`tests/tuya-cloud.test.mjs`, `tests/pages-tuya-cloud.test.mjs`), not against Tuya's cloud or a
real project.

## Discovery

There is nothing to discover on the network: `setup: ["cloud"]` lists the mini program under
*Other device*, and a launch from there lists the linked accounts' devices. Devices saved to my
devices (`via: "cloud"`, hints `{account, id, category, product}`) open the mini program on that
device alone. The project's Access ID, Access Secret and data centre are kept in the plugin's
settings (`account`, or `account.<label>` for a second project), not in the device records.

The integration's DHCP matchers (MAC prefixes of Tuya modules) do not apply to a cloud route and
are left out.
