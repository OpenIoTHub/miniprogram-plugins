# Mini programs after Home Assistant

Most devices that Home Assistant supports on a local network can be supported
by a mini program: the protocol is rewritten in JavaScript after the
integration, and the mini program reaches the devices through the **link**
(STANDARD.md [4.4](STANDARD.md#44-the-link), client [`sdk/link.js`](../sdk/link.js)).
Two tools help:

- `npm run new -- --from-ha <domain>` starts the mini program from the
  integration's `manifest.json`: discovery rules, name, category, link
  channels, and an `UPSTREAM.md` that names what it follows.
- `npm run dev` gives the mini program a link of its own on your computer's
  network, so you can develop it against real devices without the app.

No code of Home Assistant is copied into this repository.

## 1. Start from an integration

You need a checkout of [Home Assistant](https://github.com/home-assistant/core)
(a shallow clone of `dev` is enough):

```bash
git clone --depth 1 --single-branch --branch dev https://github.com/home-assistant/core.git ../home-assistant
npm run new -- com.shelly.devices --from-ha shelly --ha ../home-assistant
```

| Option | |
| --- | --- |
| `<id>` | The id of the mini program, after the protocol's or the vendor's domain (`io.esphome.native-api`, `com.shelly.devices`, `me.wled.light`). Without it the id is `cloud.iothub.ha.<domain>`, a placeholder. |
| `--from-ha <domain>` | The integration: the directory name under `homeassistant/components/`. |
| `--ha <path>` | The checkout: its root, its `homeassistant/` or its `homeassistant/components/`. |
| `--name <text>` | Display name; default the integration's name. |
| `--author <name>` | Default `OpenIoTHub`. |
| `--classes <file>` | `docs/ha-device-classes.json` of the OpenIoTHub repository, if you have it: its `broadcast_probe` marks integrations whose devices are found with a UDP broadcast. |
| `--parent <dir>` | Where `<id>/` is made; default `plugins/`. |

It copies the template like `npm run new -- <id>` does, adds
`utils/link.js` (a copy of `sdk/link.js`) and `UPSTREAM.md`, and writes the
declaration from the manifest:

| Manifest | Declaration |
| --- | --- |
| `name` | `name`, and the title of `app.json` |
| `categories`, `integration_type` | `category`: `service` for weather, messaging, productivity, finance, news, local services and voice assistants, `tool` for helpers, otherwise `device` |
| `zeroconf` | `match.zeroconf`: the type without `.local.`, `name`, `properties` as `txt` (keys in lower case; the old top-level `manufacturer`, `model` and `macaddress` too) |
| `ssdp` | `match.ssdp` with the members the standard has (`st`, `nt`, `manufacturer`, `manufacturerURL`, `deviceType`, `modelName`, `modelNumber`, `modelDescription`) |
| `bluetooth` | `match.ble`: `localName`, `serviceUuid`, `serviceDataUuid`, `manufacturerId`, `manufacturerData` (from `manufacturer_data_start`), and `connectable: true` unless the matcher says `false` (Home Assistant's default) |
| `usb` | `match.serial`: `vid`, `pid` in lower case, `manufacturer`, `description` |
| zeroconf, ssdp, bluetooth, usb, `connectivity`, `iot_class`, `mqtt` | `permissions.network`: first values, such as `mdns` and `tcp` for a `_tcp` type, `datagram` for `_udp`, SSDP or a broadcast, `ble`, `serial` |
| — | `requires.host: ["link"]`; `match.openWith: {}` when no discovery rule came out |

Home Assistant's patterns are fnmatch patterns; the standard's only wildcard
is `*`, so `?` and character classes become `*` and the rule matches a little
more. A matcher the standard cannot hold is left out: an mDNS type with `_` in
its name, a USB matcher without both ids, an SSDP matcher with only members
the standard does not have. The command prints each of these and
`UPSTREAM.md` lists them.

`UPSTREAM.md` has the Home Assistant commit (read from the checkout's
`.git`), the libraries of `requirements` with their versions, the
documentation, the code owners, and what was not turned into rules:

- **DHCP.** The gateways do not watch DHCP. The host names and MAC prefixes
  are listed for reference.
- **MQTT** topics and **HomeKit** models: listed, with the rule to add if the
  mini program should claim HomeKit accessories of those models.
- **Broadcast probes.** Many devices that the manifest only knows by DHCP are
  found with a UDP broadcast (TP-Link, WiZ, Gree, Midea, Broadlink, Magic
  Home, Govee). When the integration's code sends a broadcast, when DHCP is its
  only matcher, or when `--classes` says so, `UPSTREAM.md` says so and
  `permissions.network` gets `datagram`. Find the probe in the library and
  write `match.broadcast` by hand.

Then write the protocol, keeping `UPSTREAM.md` up to date with the versions
you follow.

## 2. The link in `npm run dev`

`npm run dev` starts a link for every session and puts it in the launch
context (`link`), as the app does when it opens a mini program for a device
on the phone's own network:

```
Link: http://127.0.0.1:53817 (token Qm9…), channels: tcp, datagram, mdns
  config values and device records in .dev/link/account.json
```

| Request | Channel | On your computer |
| --- | --- | --- |
| `CONNECT host:port` | `tcp` | a TCP connection from your computer |
| `GET /v1/datagram`, `Upgrade: oih-datagram` | `datagram` | UDP sockets of your computer (IPv4 and IPv6), broadcast allowed |
| `POST /v1/mdns` | `mdns` | an mDNS browse on your computer's networks |
| `GET /v1/gateway` | always | `{ "gateway": "", "lan": true, network, capabilities }`, capabilities `mdns` and `datagram` with `broadcast` and `multicast` |
| `/v1/config` | always | values of the mini program, in the file below |
| `/v1/devices` | always | device records of the mini program, in the same file |

Requests, answers, errors and limits are those of the app's link: the token,
`OPTIONS` without it, 403 for a channel that `permissions.network` does not
declare, 32 KiB per value, 256 KiB for the values of a mini program and
another 256 KiB for its device records, device names of 1 to 64 characters
without the spaces around them, and so on. Where the two differ, the app is
right; please report it. `ble` and `serial` are not offered, as in this
version of the app.

The values and device records are kept in `.dev/link/account.json` under the
keys the app syncs with the user's account (`oih.mp.<id>:c.<name>`,
`oih.mp.<id>:d.<device>.<name>`, `oih.device.<device>`). Each mini program
sees only its own; the file survives between sessions and can be edited or
removed by hand.

| Option | |
| --- | --- |
| `--no-link` | Launch without `link`, as an app older than the link: the mini program should ask the user to update. |
| `--link-store <file>` | Another file for the values and device records. |
| `--link-device <id>` | `link.device` in the launch context, as if the mini program was opened from that device record. |
| `--link-log` | Print every request to the link with its status. |

With the token you can try the link by hand:

```bash
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:53817/v1/gateway
curl -H "Authorization: Bearer $TOKEN" -d '{"type":"_esphomelib._tcp","timeout":2000}' http://127.0.0.1:53817/v1/mdns
```

Your computer is not a gateway: a device behind a gateway in another network
cannot be reached this way. Test that path in the app.
