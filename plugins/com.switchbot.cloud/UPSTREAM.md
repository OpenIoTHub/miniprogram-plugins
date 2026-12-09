# Upstream

This mini program is written after the Home Assistant integration `switchbot_cloud` (SwitchBot Cloud).
No code of Home Assistant is copied: the protocol is rewritten in JavaScript after the
integration and the libraries it pins below. Update this file when you follow a newer
Home Assistant or library version.

| | |
| --- | --- |
| Home Assistant | [home-assistant/core](https://github.com/home-assistant/core) at `64337aea90fb2c2bf541bc2854882e7b0017b3fe` |
| Integration | [`homeassistant/components/switchbot_cloud`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/switchbot_cloud) |
| Documentation | <https://www.home-assistant.io/integrations/switchbot_cloud> |
| Code owners | @SeraphicRav, @laurence-presland, @Gigatrappeur, @XiaoLing-git |
| Integration type | hub |
| IoT class | cloud_polling |
| Quality scale | — |
| Categories | sensors, blinds_curtains, plugs_switches |
| Connectivity | cloud |
| Lane, family | cloud, — (ha-device-classes.json) |

## Libraries

| Library | Version | |
| --- | --- | --- |
| `switchbot-api` | `3.0.0` | [PyPI](https://pypi.org/project/switchbot-api/3.0.0/) |

## API

The protocol follows SwitchBot's own description of API v1.1,
[OpenWonderLabs/SwitchBotAPI](https://github.com/OpenWonderLabs/SwitchBotAPI), not the Python
library: `GET /v1.1/devices`, `GET /v1.1/devices/{id}/status` and
`POST /v1.1/devices/{id}/commands`, signed with HMAC-SHA256 of token, time in milliseconds and
nonce under the secret, Base64 and upper case as the written procedure says (the document's
Python and JavaScript examples leave it in mixed case, so the server compares either way).
The protocol lives in `libs/protocols/switchbot-cloud`; it was tested only against a stand-in
server in `tests/switchbot-cloud.test.mjs` and `tests/pages-switchbot-cloud.test.mjs`, not against
SwitchBot's cloud or a real account.

Like the integration, status is polled; the interval grows with the number of devices shown so
that a day stays under the API's 10000 requests (60 s, or 17.28 s per device read).

## Discovery

There is nothing to discover on the network: `setup: ["cloud"]` lists the mini program under
*Other device*, and a launch from there lists the account's devices. Devices saved to my devices
(`via: "cloud"`, hints `{account, id, type, remote}`) open the mini program on that device alone.
The token and secret are kept in the plugin's settings (`account`, or `account.<label>` for a
second account), not in the device records.
