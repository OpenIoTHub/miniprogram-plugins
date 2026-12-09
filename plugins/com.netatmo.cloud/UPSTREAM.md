# Upstream

This mini program is written after the Home Assistant integration `netatmo` (Netatmo).
No code of Home Assistant is copied: the protocol is rewritten in JavaScript after the
integration and the libraries it pins below. Update this file when you follow a newer
Home Assistant or library version.

| | |
| --- | --- |
| Home Assistant | [home-assistant/core](https://github.com/home-assistant/core) at `64337aea90fb2c2bf541bc2854882e7b0017b3fe` |
| Integration | [`homeassistant/components/netatmo`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/netatmo) |
| Documentation | <https://www.home-assistant.io/integrations/netatmo> |
| Code owners | @cgtobi |
| Integration type | hub |
| IoT class | cloud_polling |
| Quality scale | bronze |
| Categories | climate.thermostats_heating, security_safety.cameras, weather_alerts |
| Connectivity | cloud, network |
| Lane, family | manual_ip, — (ha-device-classes.json) |

## Libraries

| Library | Version | |
| --- | --- | --- |
| `pyatmo` | `9.9.0` | [PyPI](https://pypi.org/project/pyatmo/9.9.0/) |

## How it differs from the integration

Home Assistant signs in with OAuth 2.0 through Home Assistant Cloud's application credentials
or an app the user registers; the client registration of Home Assistant Cloud is not ours to
use. This mini program always uses the user's own app (*My apps* at dev.netatmo.com): its
client ID, client secret and a redirect URI registered for it. The sign-in happens in the system
browser through `link.authorize` with PKCE. When the redirect URI is a loopback address
(`http://127.0.0.1:<port>/…`, the default `http://127.0.0.1:8765/netatmo`) the app listens on it
and the page goes on by itself; otherwise the user pastes the address the browser lands on.

Netatmo issues a new refresh token on every refresh and the old one stops working, so each
refreshed token is written back to the account at once. Netatmo answers an invalid or expired
access token with HTTP 403 and error code 2 or 3, not 401: the token is refreshed and the request
sent again once.

The scopes asked for are the weather and heating ones (`read_station`, `read_thermostat`,
`write_thermostat`), the security ones (`read_camera`, `write_camera`, `read_presence`,
`write_presence`, `read_smokedetector`, `read_carbonmonoxidedetector`), the Legrand / BTicino
control ones (`read_magellan`, `write_magellan`, `read_bubendorff`, `write_bubendorff`,
`read_smarther`, `write_smarther`, `read_mhs1`, `write_mhs1`, `read_mx`, `write_mx`, `read_bfi`,
`write_bfi`) and `read_homecoach`. The schedule and event services of the integration, the energy
meters and the person home/away services are not covered.

A room with a thermostat (NATherm1, OTM, BNS) or valves (NRV) is one climate entity, as in the
integration: presets `schedule`, `away` and `frost_guard` set the whole home's mode
(`setthermmode`), `boost` sets the room to `max` (valves: manual 30 °C); a target temperature is
a manual setpoint for the home's default duration; off is the room's `off` mode (valves: manual
7 °C); auto puts the room back on the home's mode (`home`) where the integration sets the whole
home to its schedule. The state is `heat` while a manual or max setpoint is in effect. Preset
names other than `away` and `boost` are shown in English for now.

A weather station and each of its modules give one sensor per data type they declare
(temperature, humidity, CO₂, noise, pressure; rain, rain in the last hour and today; wind and
gust strength and direction) and modules their battery. A Healthy Home Coach gives the same
sensors from `gethomecoachsdata` plus its health index.

Security and control modules of a home are each their own device. A camera (NACamera, NOC) or
doorbell (NDB, NPC) is a monitoring switch; the page also shows its latest picture, fetched as
bytes and shown as a data URL, since the entity library has no camera or image domain. The picture
comes from the camera's `vpn_url` (or `local_url` when the home reports the camera as local) at
`/live/snapshot_720.jpg`; when a restricted token reports no address, the picture of the latest
event is used instead (`getevents`, then `getcamerapicture` when the event names an id and a key).
Live video is not played. The Presence floodlight (NOC) is a select of on, off and auto. A door tag
is an opening sensor (open against every other status) plus its battery. A siren shows its status
and nothing else: sounding it goes through `app.netatmo.net`, which the public API refuses with
error 21. Smoke and CO alarms have no status in `homestatus`; their state comes from the latest
event (`smoke` with sub type 1, `co_detected` with sub type 1 or 2), so an alarm shows up at the
next read rather than when it happens.

Legrand and BTicino modules go through `setstate`. Dimmers (NLF, NLFE, NLFN) are lights with a
brightness, the other light types plain on and off; switches and plugs report on and off; shutters
take a target position, with open, close and stop (−1); the fan (NLLF) has two speeds as presets.
Each change carries the module's bridge.

Home Assistant gets changes pushed by Netatmo webhooks (which need a public address) on top of
polling; this mini program reads while it is open: each home's status and all stations every
five minutes, and the home three seconds after a command.

## API

Followed from Netatmo's documentation, not from `pyatmo`:

- [Authorization code grant](https://dev.netatmo.com/apidocumentation/oauth): the authorize and
  token endpoints at `api.netatmo.com/oauth2/`, scopes, refresh tokens that change on refresh,
  access tokens of 10800 seconds.
- [Energy](https://dev.netatmo.com/apidocumentation/energy): `GET /api/homesdata`,
  `GET /api/homestatus?home_id=`, `POST /api/setroomthermpoint` (`home_id`, `room_id`, `mode`
  manual, max, home or off, `temp`, `endtime`) and `POST /api/setthermmode` (`home_id`, `mode`
  schedule, away or hg).
- [Weather](https://dev.netatmo.com/apidocumentation/weather): `GET /api/getstationsdata` and
  the members of `dashboard_data`.
- [Security](https://dev.netatmo.com/apidocumentation/security): `GET /api/getevents`,
  `GET /api/getcamerapicture` and the camera `vpn_url` snapshot at `/live/snapshot_720.jpg`.
- [Control](https://dev.netatmo.com/apidocumentation/control): `POST /api/setstate` with a JSON
  body `{ home: { id, modules: [{ id, bridge, … }] } }`.
- [Air care](https://dev.netatmo.com/apidocumentation/aircare): `GET /api/gethomecoachsdata`.
- Errors as `{ "error": { "code", "message" } }`; codes 9, 10, 13, 21 and 26 are told apart.

The protocol lives in `libs/protocols/netatmo`. It was tested only against a stand-in server
(`tests/netatmo.test.mjs`, `tests/pages-netatmo-cloud.test.mjs`), not against Netatmo's cloud,
a real Netatmo app or real devices.

## Discovery

There is nothing to discover on the network: `setup: ["cloud"]` lists the mini program under
*Other device* (it needs an app with `link-authorize`), and a launch from there lists the rooms
that heat and the weather stations. Rooms and stations saved to my devices (`via: "cloud"`,
hints `{account, id, kind, home, room}`, `{account, id, kind, station}`,
`{account, id, kind, coach}` or `{account, id, kind, home, module}`) open the mini program
on that one alone. The client ID, client secret, redirect URI and token are kept in the plugin's
settings (`account`, or `account.<label>`), not in the device records.

Home Assistant also hands some HomeKit accessories (`Healthy Home Coach`, `Netatmo Relay`,
`Presence`, `Welcome`) to the integration; those are local HomeKit devices, not this cloud
route, and are left out.
