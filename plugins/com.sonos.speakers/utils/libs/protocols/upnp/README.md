# `protocols/upnp`

[简体中文](README.zh-CN.md)

UPnP and DLNA for mini programs: the device description, SOAP actions,
DIDL-Lite, SSDP search over the link, GENA helpers, and the media renderer
and media server profiles as Home Assistant's `dlna_dmr` and `dlna_dms` use
them (async-upnp-client 0.49.1, Home Assistant `64337aea`). Requires `net`
and `bytes`. ES5, no Node modules.

```
node tools/lib/libs.mjs add plugins/<id> protocols/upnp      # also copies net and bytes
```

```js
var oih = require('../../utils/oih.js');
var link = require('../../utils/link.js').of(oih.context);
var net = require('../../utils/libs/net/index.js');
var upnp = require('../../utils/libs/protocols/upnp/index.js');

var client = net.create(link);
var opened = upnp.fromLaunch(client, oih.context);          // { device, found }
opened.device.load().then(function (device) {
  var renderer = new upnp.Renderer(device);
  return renderer.prepare().then(function () { return renderer.poll(); });
});
```

## Reaching the device

The app found the device with its own SSDP search (STANDARD.md 4.1) and
hands over `ha.host`, `ha.port`, `ha.location`, `ha.udn` and the other
`ha.*` members in `endpoint.txt`. The URLs in a description name the
device's real address, while the mini program connects to `endpoint.host`
and `endpoint.port` (a tunnel on `127.0.0.1` behind a gateway, and also on
the phone's own network). `context.fromContext(oih.context)` returns `{ host,
port, location, udn, deviceType, friendlyName, …, reach }`; `reach(host,
port)` maps the device's address (and every port of `oih.context.ports`) to
where the app made it reachable, and leaves other addresses alone: with
`net` on `auto` they go through the link's `tcp` channel, or straight from
the container when there is no link. Requests carry the device's own
address in `Host`.

`context.descriptionUrl(found, fallbackPath)` is the path of `ha.location`
on the device's address (the app reads it from there as well).
`upnp.fromLaunch(client, context, { fallbackPath, reach, timeout })` puts
both together.

## `Device` and `Service`

| | |
| --- | --- |
| `new Device({ client, location, reach, timeout })` | `client` is `net.create(link)`; `location` the URL of the description (or `base`, the device's `http://host:port/`, when only `serviceAt` is used). |
| `load()` | Fetches and reads the description. Resolves with the device. |
| `info()` | The root device: `deviceType`, `friendlyName`, `manufacturer`, `manufacturerURL`, `modelName`, `modelNumber`, `modelDescription`, `serialNumber`, `UDN` (`udn`), `presentationURL`, `icons`, `services`, `devices`. |
| `findDevice(type)`, `service(type)` | The device or service of a type in the tree, or null. A type with a version also matches higher versions. |
| `serviceAt(type, controlURL, { SCPDURL, eventSubURL })` | A service known without a description. |
| `http({ url, method, headers, body, timeout })`, `fetch(url)` | Raw requests through `reach`. |
| `service.call(action, args)` | Resolves with the out-arguments as strings. Arguments go in SCPD order when the SCPD is loaded. Booleans are sent as `1`/`0`. |
| `service.scpd()`, `loadScpd()` | The SCPD `{ actions, variables }`; `loadScpd` resolves with null instead of failing. |
| `service.hasAction(name)`, `variable(name)` | `true`/`false`, or `null` before the SCPD is read; a variable has `dataType`, `allowed`, `range`. |

Errors are `OihError`s: `upnp_<code>` (a UPnP fault, with `upnpCode` and
`description`; `soap.ERRORS` names the common codes), `soap_fault`,
`http_<status>`, `protocol` (not SOAP, not a description), `xml`,
`unsupported` (https), and the codes of `net` (`unreachable`, `timeout`, …).

## Events: polling instead of GENA

A GENA subscriber gives the device a callback URL and receives `NOTIFY`
requests on it. A mini program cannot listen on a port, and the host does
not offer a callback yet, so the profiles poll. `new Poller(task, {
interval, errorInterval, onError, onRecover })` runs `task()` one at a time
with `start()`, `now()`, `stop()`. `gena.subscribe(service, callbackUrl,
seconds)`, `renew`, `unsubscribe`, `parsePropertySet(body)` and
`parseLastChange(text)` (`{ "<InstanceID>": { variable: value | {
"<channel>": value } } }`) are ready for a host that delivers notifications.

## SSDP

`ssdp.search(link, { st, timeout, mx, hosts, multicast })` sends `M-SEARCH`
over the link's `datagram` channel (declare it) to `239.255.255.250:1900`
when the gateway's `datagram` capability has `multicast`, and unicast to
`hosts`. It resolves after `timeout` ms with `[{ address, port, st, usn,
location, server, maxAge, headers }]`. `searchRequest`, `parseMessage` and
`maxAge` are the codec.

## DIDL-Lite

`didl.parse(text)` → `[{ kind, id, parentId, title, upnpClass, artist,
album, albumArtUri, childCount, resources: [{ uri, protocolInfo, mimeType,
duration, size }], uri, duration, resMD, … }]`. `didl.build({ uri, title,
mimeType, upnpClass, artist, album, albumArtUri, duration })` writes the
metadata of one item for `SetAVTransportURI`. `parseDuration`,
`formatDuration` (`H:MM:SS`), `mimeOf(url)`, `classOf(mime)`.

## Renderer (`dmr.js`)

`new Renderer(device)` on a loaded device with AVTransport and/or
RenderingControl. `prepare()` reads the SCPDs (volume range, play modes,
seek modes) and the presets. `poll()` resolves with `{ transportState,
playMode, actions, volume, muted, title, artist, album, albumArtUri,
duration, position, uri }` and rejects when the device is gone.
`entity(snapshot)` is `{ state, attributes }` of a `media_player` with
`supported_features` decided as in `dlna_dmr`. Commands: `play`, `pause`,
`stop`, `next`, `previous`, `seek(seconds)`, `setVolume(0–1)`,
`setMute(bool)`, `selectPreset(name)`, `setShuffle(bool)`,
`setRepeat('off'|'one'|'all')` (play modes chosen in `dlna_dmr`'s order),
`playMedia(url, { title, mimeType, metadata, autoplay })`, `sinkProtocols()`.
`handle(call)` carries out a call of `libs/entities`.

## Media server (`dms.js`)

`new MediaServer(device)`; `prepare()`; `browse(objectId, { start, count,
sort })` → `{ items, returned, total, updateId }` (root `0`);
`metadata(objectId)`; `search(containerId, criteria)` with
`dms.titleContains(text)`.

## Limits

- No GENA notifications (above); no HTTPS (UPnP devices serve plain HTTP).
- The XML reader is not validating and expands only the predefined entities
  and character references.
- Descriptions and answers are limited to 4 MiB, XML documents to 8 MiB and
  64 levels.
