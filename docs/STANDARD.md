# The OpenIoTHub plugin standard, apiLevel 2

This document defines what a **mini program plugin** for the OpenIoTHub app is,
how the app decides which plugin opens a device, what a mini program receives
when it is opened, and what it can and cannot do. Together with
[`schema/oih-plugin.schema.json`](../schema/oih-plugin.schema.json),
[`schema/index.schema.json`](../schema/index.schema.json) and the conformance
cases in [`tests/fixtures/declaration_cases.json`](../tests/fixtures/declaration_cases.json)
it is normative: the app and the tools of this repository implement it, and
both run the same conformance cases.

Mini programs are **standard WeChat-style mini programs** (`app.json`, pages of
WXML, WXSS and JavaScript, the `wx` API). The app runs them in the
[Dimina](https://github.com/didi/dimina) container of DiDi: the native Android
and iOS containers on phones, the Dimina Desktop runtime on macOS, Windows and
Linux. Dimina defines the language, the components and the `wx` API; this
document only adds what is particular to the OpenIoTHub app.

The words *must*, *must not* and *may* are requirements on a host (the app, or
the development tools of this repository) or on a mini program, as the sentence
says.

Level 2 replaces level 1 entirely. Level 1 (HTML pages in a web view, served by
a session on the loopback address, `window.oih`) is no longer run by the app.

## 1. Plugins

The app opens a device or a service with a **plugin**. There are two kinds:

| | Native plugin | Mini program plugin |
| --- | --- | --- |
| Written in | Dart / Flutter, inside the app | WXML, WXSS and JavaScript (a WeChat-style mini program) |
| Distributed | with a release of the app | as a Dimina package (zip), listed in the catalog built from this repository |
| Written by | the maintainers of the app | anyone; submitted by pull request |
| Runs | as a page of the app | in the Dimina container, as a mini program of its own |

Both kinds are declared the same way and are matched by the same rules. This
document is about mini programs; where native plugins matter (precedence), it
says so.

## 2. The three ways a plugin is used

An **endpoint** is one address the app can open: a service found on the local
network, a service found by a gateway in a remote network and tunnelled to the
app, a device of the user's account that is reached through the cloud, or a
port mapping the user added by hand.

1. **mDNS type** (`match.mdnsTypes`). The mDNS service type maps straight to a
   plugin. This is for devices and software that already advertise a service
   type of their own (`_ssh._tcp`, `_home-assistant._tcp`, …) and cannot be
   changed.
2. **TXT record** (`match.txt`, and the id). This is the convention of the app
   for new devices: they all advertise the type `_iotdevice._tcp` and say what
   they are in the TXT record. A device whose TXT record has
   `model=<id of a plugin>` is opened with that plugin. A plugin may declare
   more TXT rules.
3. **Chosen by the user** (`match.openWith`). A port mapping that the user
   added by hand carries no description of what is behind it. The user picks a
   plugin from the *Open with* list.

### 2.1 TXT rules

A TXT rule is an object of one to eight conditions, `{ "<key>": "<pattern>" }`.
It matches a TXT record when **every** condition matches:

- keys are written in lower case in the declaration and are compared without
  regard to case (RFC 6763);
- values are compared exactly and with regard to case; `*` in a pattern matches
  any run of characters, including none. No other character is special.

Every mini program has the built-in rule `{ "model": "<its id>" }`. For an
endpoint that the app knows a model for (a cloud device has no TXT record, but
has a model) the model counts as the TXT member `model`.

The **specificity** of a rule is the sum over its conditions of 2 for a pattern
without `*` and 1 for a pattern with `*`.

### 2.2 Automatic matching and its precedence

When an endpoint is found, a host determines its plugin like this:

1. **TXT first.** Among all plugins that have a TXT rule matching the endpoint,
   the best one wins:
   1. a native plugin before a mini program, an installed mini program before
      one that is only in the catalog;
   2. then the rule with the higher specificity;
   3. then registration order: native plugins in the order of the app, then
      installed mini programs by id, then the others by id.
2. **Then a zeroconf rule with conditions.** A `match.zeroconf` rule (3.2)
   that gives an instance `name` or `txt` values and matches the endpoint wins
   over the owner of its mDNS type.
3. **Then the mDNS type.** If nothing above matches, the plugin that owns the
   mDNS type of the endpoint is used.
4. **Then the other discovery rules:** a `match.zeroconf` rule that gives only
   a type, and the `match.ssdp` or `match.broadcast` rule that found the
   endpoint (4.1).
5. **Otherwise no plugin.** The app shows its generic device page.

What the device says about itself (TXT) is more specific than its type, which
is why TXT comes first. An instance name or TXT values on a shared type such
as `_http._tcp` say more than the type too: the Shelly mini program opens the
`_http._tcp` services named `shelly*`, the native plugin that owns
`_http._tcp` opens all the others and stays under *Open with* (2.3) for every
one of them.

A model or an mDNS type has **one owner**. Claims are processed in
registration order (the order of 1.iii), and a claim on something that already
has an owner has no effect. Consequently:

- a mini program can never take a model or an mDNS type away from a native
  plugin (a zeroconf rule with conditions claims the services it names, not
  the type). The names native plugins own are listed in
  [`reserved.json`](../reserved.json), and the tools of this repository refuse
  a mini program that claims one of them;
- a mini program whose id equals the id of a native plugin is not registered at
  all; neither is a mini program whose appId (3.1) equals the appId of one
  registered before it;
- in this repository two mini programs cannot claim the same model or mDNS
  type, and a rule that only looks at the model (`{"model": "com.vendor.*"}`)
  cannot match a model that belongs to someone else. `npm run validate`
  enforces this. Rules with more conditions may overlap; specificity decides.

A mini program in the catalog takes part in matching **before it is
installed**: when a matching device shows up the app already knows what opens
it, and downloads the package when the user opens the device for the first
time (after asking, see 5.2).

### 2.3 Open with

For a port mapping the list contains every plugin that declares
`match.openWith` and whose `protocols` contain the protocol of the mapping
(`tcp` or `udp`).

- A plugin is **recommended** when it is the plugin automatic matching would
  choose for the endpoint, or when its `ports` contain the remote port of the
  mapping.
- Recommended plugins come first; among the others, lower `order` comes first;
  with equal `order`, native plugins come before mini programs.
- A mini program that is in the catalog but not installed is listed only when
  it is recommended. The others are found on the *Mini programs* page.

A plugin opened this way receives `"match": "manual"` in its launch context.

### 2.4 Advice for device makers

- New device: advertise `_iotdevice._tcp` and put `model=<id of your mini
  program>` into the TXT record. Add `name` (shown to the user) and `id` or
  `mac` (a stable identifier; without one the app uses `host:port`).
- Existing device with a service type of its own: declare that type in
  `match.mdnsTypes`. Note that iOS only lets an app browse service types that
  are listed in the app itself, so such a device is found on iOS only through
  a gateway until a release of the app lists the type. With `_iotdevice._tcp`
  there is no such limit.
- `requires.txt` lists TXT keys without which your mini program cannot work;
  the app then tells the user instead of opening it.

## 3. The mini program and its package

### 3.1 The source

A mini program is a directory that the Dimina compiler `dmcc` builds:

```
project.config.json   "appid": the appId below
app.json              pages, window, … as in any mini program
app.js, app.wxss
pages/…               WXML, WXSS, JS and JSON of every page
utils/oih.js          optional: the helper of this repository (sdk/oih.js), unchanged
oih.plugin.json       the declaration (3.2)
icon.png              the icon named by the declaration
```

- **appId.** Dimina identifies a mini program by an appId of letters, digits,
  `_` and `-`. The appId of a mini program is **its id with every dot replaced
  by an underscore** (`com.example.devices.plug` → `com_example_devices_plug`),
  and `project.config.json` must say so. Two ids that give the same appId
  cannot both be installed.
- **Entry page.** The first page of `app.json` (or its `entryPagePath`) is
  where the app opens the mini program.
- **File names.** Every path is made of segments of ASCII letters, digits,
  `.`, `_` and `-`, separated by `/`; no segment starts with a dot. Links are
  refused.
- **Icon.** `icon`, when given, must be in the directory and be a PNG. This
  repository requires a square icon of 96 to 512 pixels and at most 100 KiB.

### 3.2 The declaration

`oih.plugin.json` must conform to
[`schema/oih-plugin.schema.json`](../schema/oih-plugin.schema.json). A summary:

| Member | Required | Meaning |
| --- | --- | --- |
| `apiLevel` | yes | `2`. The level of this standard the mini program is written for. |
| `id` | yes | Reverse-domain name under a domain you control, lower case, at most 100 characters: `com.example.devices.plug`. Also the default model (2.1) and the source of the appId (3.1). |
| `version` | yes | `major.minor.patch`, digits only, each part 0 to 999. The Dimina `versionCode` is `major * 1000000 + minor * 1000 + patch`. |
| `name` | yes | At most 60 characters; a string, or one string per language tag (`{"en": "…", "zh": "…", "zh-TW": "…"}`). |
| `author` | yes | `{ "name", "email"?, "url"? }`. |
| `description` | this repository | At most 500 characters; string or per language. |
| `license` | this repository | SPDX identifier. |
| `icon` | this repository | Path of a PNG in the directory. |
| `homepage` | no | http(s) address. |
| `category` | no | `device`, `service` (default) or `tool`. Only groups lists. |
| `match.mdnsTypes` | no | Way 1. Up to 16 types such as `_example-plug._tcp`. The service name after the leading `_` is letters, digits, `-` and `_`, and starts and ends with a letter or digit (`_zigstar_gw._tcp`); the same holds for the `type` of `match.zeroconf`. |
| `match.txt` | no | Way 2. Up to 32 TXT rules besides the built-in one. |
| `match.openWith` | no | Way 3. `{ "ports"?: [..], "protocols"?: ["tcp"], "order"?: 100 }`. Present (even empty) means: list me under *Open with*. |
| `match.zeroconf` | no | Discovery. Up to 32 `{ "type", "name"?, "txt"? }`: an mDNS type that is shared (`_http._tcp`), told apart by the instance name or TXT values. A TXT value may contain `*`, or be `&mask=bits` (decimal): `(value & mask)` equals `bits`. HomeKit accessories that are not paired yet are `sf` of `&1=1`, so the add card is only for those. Does not own the type. |
| `match.ssdp` | no | Discovery. Up to 32 rules on the SSDP answer and the UPnP description: `st`, `nt`, `manufacturer`, `manufacturerURL`, `deviceType`, `modelName`, `modelNumber`, `modelDescription`. |
| `match.ble` | no | Discovery. Up to 32 rules on Bluetooth LE advertisements: `localName`, `serviceUuid`, `serviceDataUuid` (lower case), `manufacturerId`, `manufacturerData` (hex prefix), `connectable`. |
| `match.serial` | no | Discovery. Up to 32 `{ "vid", "pid", "manufacturer"?, "description"? }` of USB serial adapters on the gateway; ids are four lower-case hex digits. |
| `match.broadcast` | no | Discovery. Up to 8 `{ "port", "payload", "address"?, "replyPort"? }`: a UDP probe (hex) the host sends to `255.255.255.255` or a multicast group. `replyPort` binds the socket to that local port, for a device that answers a fixed port (Govee answers 4002). The host skips the rule when it cannot bind it. |
| `setup` | no | The mini program can be opened without a device, to add one (4.1, match `setup`): `["local"]` when it asks for the address of a device on a local network, `["cloud"]` when it signs in to the vendor's cloud, or both. A mini program that can only be opened this way declares `requires.host: ["link-cloud"]`. |
| `requires.txt` | no | TXT keys the endpoint must have. |
| `requires.host` | no | Features the host must have: `link`, `link-tls`, `link-ble`, `link-serial`, `link-multicast`, `link-datagram-port`, `link-cloud`, `link-authorize` (4.4). A host that lacks one asks the user to update the app instead of opening the mini program. |
| `permissions.ports` | no | Up to 16 other TCP ports of the same device: `[8081, 23]`. |
| `permissions.internet` | no | Up to 16 origins on the internet: `https://api.example.com`, `wss://*.example.com`. |
| `permissions.network` | no | Channels of the link (4.4): any of `tcp`, `datagram`, `ble`, `serial`, `mdns`. |
| `mcp` | no | Tools the host's AI can call without opening the page. See 3.4. |

**Discovery rules** (`zeroconf`, `ssdp`, `ble`, `serial`, `broadcast`) tell the
host how to find devices for the mini program through the gateway. They are
written after the matchers of Home Assistant integrations, so one rule can be
taken over from a `manifest.json`. A host that does not discover devices this
way ignores them. Where they stand among the three ways is in 2.2; what an
endpoint found by them carries, and how the host compares them, is in 4.1.

"this repository" means: optional in the standard (a package you install from
a file may leave it out), required for a submission.

**Unknown members.** A host ignores members of the declaration that this level
does not define. The validator of this repository reports them, because an
unknown member in a submission is almost always a typo.

**Numbers.** Where the schema asks for an integer, `1.0` is an integer: many
JSON parsers cannot tell `1` from `1.0`.

### 3.3 The package

A mini program is distributed as a **Dimina package**: a zip with

```
config.json        {"appId", "name", "path", "versionCode", "versionName"}
oih.plugin.json    the declaration, verbatim
oih.icon.png       the icon (when the declaration names one)
mcp/bundle.js      the MCP service, when the declaration has `mcp` (3.4)
main/…             the output of dmcc for the main package
<root>/…          the output of dmcc for each subpackage (its root in app.json)
```

`config.json` is what Dimina reads: `appId` and `versionCode` as in 3.1 and
3.2, `versionName` is the version, `name` the English name, and `path` the
entry page. `npm run pack` and `npm run build` produce exactly this.

- **Paths.** Every path in a package is made of segments of ASCII letters,
  digits, `.`, `_` and `-`, separated by `/`; no segment starts with a dot and
  a path is at most 255 characters. A host must refuse a package that contains
  any other path; links are refused too.
- **Limits.** A host must refuse a zip larger than 16 MiB, or one that unpacks
  to more than 64 MiB or more than 2000 files. Mini programs submitted to this
  repository are limited to 8 MiB and 500 files of source.
- **Consistency.** `config.json` must name the appId and version of the
  declaration, and `main/app-config.json` and `main/logic.js` must exist.
  A declaration with `mcp` must be packed with `mcp/bundle.js`.

### 3.4 MCP service

`mcp` is optional. When it is present the mini program exposes tools to the
host's AI in addition to its page. The page still opens in the Dimina
container. The service does not open the page and does not listen on a port.

| Member | Meaning |
| --- | --- |
| `entry` | A `.js` file in the mini program that exports `call(name, args, endpoint)`. It may `require` other files in the mini program by a relative path. |
| `namespace` | Prefix of the names the AI sees: `<namespace>_<tool>`. Lower case letters, digits and single underscores. |
| `summary` | What the service is, in English. The host shows it with every tool. |
| `tools` | One to 32 actions. Each has `name`, `description`, optional `readOnly` and optional `params`. A parameter is `string`, `integer`, `number` or `boolean`, with the same limits as a host-side tool (`required`, `options`, `min`, `max`, `maxLength`). A tool must not declare a parameter named `device`. |

The host matches an endpoint to the mini program by the TXT record (the id and
the other TXT rules) and then by the mDNS type — the same rules as opening
the page (2.2). A port listed under `openWith` does not by itself attach the
tools.

`tools/list` is answered from this object. The host does not run the script
to list tools. On `tools/call` the host checks the arguments, makes the
device's address reachable the same way it does before opening the page, and
calls `call`. One runtime is started per mini program, on the first call, and
stopped when the package is replaced or the app exits. Each call carries the
endpoint it is for (`id`, `name`, `model`, `mdnsType`, `origin`, `protocol`,
`host`, `port`, optional `remoteHost` and `remotePort`, `txt`, and `link` when
the mini program declares `requires.host` with `link` or `permissions.network`).

The script reaches that device through `oih.http`, or through sandboxed TCP
(`wx.createTCPSocket()` / `oih.tcp`, restricted to the endpoint itself and the
call's loopback `link` service):

```js
const response = await oih.http({
  method: 'GET',
  path: '/status',
  query: { status: 'on' },
  headers: { Authorization: 'token' },
  body: { relay: 1 },
  rawBody: 'plain text or form body',
  timeoutMs: 6000,
  checkStatus: true
});
// response is { status, body, headers } and body is the response text
```

`method` defaults to `GET`. `path` is a path on the device, starting with `/`.
`query` values are sent as text. `headers`, when present, are added to the
request. `body`, when present, is sent as JSON; otherwise `rawBody`, when
present, is sent as raw UTF-8 text. `timeoutMs`, when omitted, is the host's AI
timeout (this app uses 6 seconds). `checkStatus` defaults to true: a status
outside 200–299 rejects the call. `false` returns the status, body and response
headers anyway (a JSON-RPC endpoint that answers 400 with an error object).
Mini programs that declare `link` may require `utils/link.js` (`link.of({ link: endpoint.link })`)
and reuse their protocol libraries over the call's link service. The host
enforces the same `permissions.network` channels and sandbox limits as when
opening the page.

`call` may be asynchronous. It returns a JSON value. The host publishes the
tool to its one AI server as `<namespace>_<name>` with an extra required
`device` argument, so one catalog covers every device the mini program matches.

## 4. The launch

### 4.1 The launch context

The app opens the entry page with one query parameter, `oih`, whose value is
the **launch context**: a JSON object, UTF-8, encoded as base64url without
padding.

```
pages/index/index?oih=eyJhcGlMZXZlbCI6Miwi…
```

`App.onLaunch(options)` receives it in `options.query`, the entry page in its
`onLoad(query)`. The helper [`sdk/oih.js`](../sdk/oih.js) decodes it
(`oih.init(options)`, see [API.md](API.md)).

| Member | Meaning |
| --- | --- |
| `apiLevel` | Level of the standard the host implements. |
| `plugin` | `{ id, version }` of the running mini program. |
| `match` | How the endpoint was mapped to this mini program: `mdnsType`, `txt` or `manual` (the three ways of section 2), `zeroconf`, `ssdp` or `broadcast` when one of its discovery rules (3.2) found it, or `setup` when the user opened it without a device to add one (below). |
| `endpoint.id` | Stable identifier of the device or service. |
| `endpoint.name` | Display name, including a name the user gave it. |
| `endpoint.model` | `model` of the TXT record, or `null`. |
| `endpoint.mdnsType` | mDNS service type, or `null`. |
| `endpoint.origin` | `lan` (found on the local network), `tunnel` (behind a gateway), `cloud` (a device of the account reached through the cloud MQTT server, a cloud device record, or a `setup` launch on the cloud route). |
| `endpoint.protocol` | `tcp` or `udp`: the transport protocol of the port. |
| `endpoint.host`, `endpoint.port` | The address the mini program connects to. For `tunnel` this is a port of the app on `127.0.0.1` that leads to the device. |
| `endpoint.remoteHost`, `endpoint.remotePort` | For `tunnel`: the address of the device in the gateway's network. Otherwise `null`. |
| `endpoint.txt` | The TXT record. For an mDNS service it also holds the instance name as `instance`, unless the TXT record has a key of that name. For an endpoint found by a discovery rule it holds the `ha.*` members below. For `cloud` it holds what the app itself uses to reach the device through the MQTT server, including the device's credentials there. |
| `ports` | For every port of `permissions.ports` the host could make reachable: `{ "<device port>": { host, port } }`, the address to connect to. |
| `permissions` | `{ ports, internet }` as declared. |
| `link` | Present when the host runs a link for this launch (4.4): `{ url, token, gateway, lan, via, network, device, features }`. `via` is `local` or `cloud` (the cloud route of 4.4; absent in an older host, which is always local); `network` is the channels allowed; `device` is the `id` of the device record the launch was opened from, or `""`; `features` the host features of the link. |
| `app` | `{ name, version, platform, locale }`. `platform` is `android`, `ios`, `macos`, `windows`, `linux`, or `dev` in the development tools. |
| `theme` | `dark` and the colours of the app as `#rrggbb`: `primary`, `onPrimary`, `primaryContainer`, `onPrimaryContainer`, `secondaryContainer`, `onSecondaryContainer`, `background`, `surface`, `surfaceVariant`, `onSurface`, `onSurfaceVariant`, `outline`, `error`, `onError`. |

A host may add members; a mini program must ignore members it does not know.

**Launches without a device.** A mini program that declares `setup` (3.2) is
listed under *Other device* of the host's device list. The user picks it and
a route among those it declares: `local` on the phone's network or through
one of the account's gateways, or `cloud`. The launch then has:

- `match`: `setup`;
- `endpoint`: `id` `setup:<mini program id>`, `name` the mini program's name,
  `host` `""`, `port` 0, `txt` `{}`, `model` and `mdnsType` `null`, and
  `origin` `lan` (the phone's network), `tunnel` (`runId` the chosen gateway,
  `remoteHost` and `remotePort` `null`) or `cloud`;
- `ports`: `{}`;
- `link` as usual, with `device` `""` and `via` the route.

The mini program asks for an address or signs in, finds the device through
the link, and saves it as a device record (4.4); from then on the user opens
it from the record. A host older than `setup` has no such entry.

**Discovered endpoints.** An endpoint that a discovery rule found carries what
the device answered in `endpoint.txt`, under keys that start with `ha.` and are
in lower case (so they never clash with the device's own TXT keys, and a TXT
rule can name them). A key is left out when the answer had nothing for it.
The zeroconf keys are only added when a `match.zeroconf` rule chose the
mini program; an endpoint claimed by a TXT rule or an owned mDNS type keeps
its TXT record as it was.

| Key | Found by | Value |
| --- | --- | --- |
| `ha.source` | all | `zeroconf`, `ssdp` or `broadcast`. |
| `ha.host`, `ha.port` | all | The device's address (usually an IP address) and port in its own network. Behind a gateway this is `endpoint.remoteHost` and `endpoint.remotePort`. On the local network `endpoint.host` is a port of the app on `127.0.0.1` (4.2), so this is where the device's address is. The port is the SRV port, the port of `LOCATION`, or the port the broadcast answer came from. |
| `ha.type`, `ha.name`, `ha.hostname` | zeroconf | Service type, instance name, and the host name of the SRV record without the trailing dot (`shelly1-ab12.local`). |
| `ha.st`, `ha.usn`, `ha.location`, `ha.server` | ssdp | `ST`, `USN`, `LOCATION` (as sent) and `SERVER` of the answer that matched. |
| `ha.devicetype`, `ha.friendlyname`, `ha.manufacturer`, `ha.manufacturerurl`, `ha.modelname`, `ha.modelnumber`, `ha.modeldescription`, `ha.serialnumber`, `ha.udn`, `ha.presentationurl` | ssdp | The members of the root device in the UPnP description, when the host could read it (embedded devices are not looked at). `ha.udn` is a stable identifier of the device. |
| `ha.probe_address`, `ha.probe_port`, `ha.probe` | broadcast | The probe the device answered: address (`255.255.255.255` or a multicast group), port, and payload in lower-case hex. |
| `ha.probe_reply_port` | broadcast | Present when the rule set `replyPort`: the local port the answer was received on. |
| `ha.payload` | broadcast | The answer, in lower-case hex, at most 1500 bytes. |

The `endpoint.id` of an endpoint found by `ssdp` or `broadcast` is
`<address>:<port>@<gateway>#<mini program id>` (`local` instead of the
gateway on the local network); a zeroconf endpoint has the id of any other
mDNS service (2.4).

How the host runs and compares discovery rules:

- **Precedence** is the one of 2.2: TXT rules, then zeroconf rules with a
  `name` or `txt`, then the owner of the mDNS type, then zeroconf rules with
  only a type and the `ssdp` and `broadcast` rules. Among zeroconf rules one
  with `txt` comes before one with only a `name`, which comes before one with
  only a `type`. Among `ssdp` rules the higher specificity (2.1, counted over
  the members) comes first. Then, as everywhere, a native plugin before an
  installed mini program before one that is only in the catalog, then by id.
  Mini programs that declare the same `broadcast` probe (address, port, payload and
  `replyPort`) share one probe; its answers go to the first of them in this order.
- **Case.** The host compares the values of zeroconf rules (type, instance
  name, TXT keys and values) and of `ssdp` rules without regard to case, as
  Home Assistant does; `*` is the only wildcard. (TXT rules of 2.1 keep their
  case-sensitive values.)
- **`nt` and `st`.** The host searches (`M-SEARCH`) and does not listen for
  announcements, and a search answer has an `ST` but no `NT`. An `nt` member
  is therefore compared with `NT` when the answer has one, and with `ST`
  otherwise.
- **The UPnP description** is read only from the device that answered: the
  host takes the port and path of `LOCATION` and the address the answer came
  from. A `LOCATION` that names another host is not followed; `ha.location`
  still holds it as sent.

### 4.2 Reaching the device

A mini program reaches its device with the standard API of the container:
`wx.request`, `wx.connectSocket`, `wx.createTCPSocket` and
`wx.createUDPSocket`, addressed to `endpoint.host` and `endpoint.port`, or to
an address of `ports`. The host makes these addresses reachable **before** it
opens the mini program:

- `lan`: the address of the device itself.
- `tunnel`: a TCP port of the app on `127.0.0.1` that the gateway forwards to
  the device. For every port of `permissions.ports` the host asks the gateway
  for another mapping; a port it cannot map is left out of `ports`. Other UDP
  ports of a tunnelled device are not available.
- `cloud`: the address the app has for the device, if any; the TXT record
  carries what is needed to reach it through the MQTT server.

The mappings live as long as the mini program runs (5.3).

A mini program may also ask for **one more TCP port of the same device**
while it runs, with the extension event `reach` (4.3). The port number is the
port on the device, not a port the app has already chosen. The host maps at
most eight such ports for the launch, on top of `permissions.ports`, and
releases them with the others when the launch ends. A cloud device has no
other ports. The helper answers a device on the local network by itself
(`endpoint.host` and the requested port) and does not call the host.

The Dimina containers (1.9.2) open only `wss://` with `wx.connectSocket`.
A WebSocket without TLS, which is what devices on a local network and
tunnelled ports have, runs over `wx.createTCPSocket` instead; the helper's
`oih.device.webSocket` does this (API.md). A TCP socket delivers its events
only to listeners registered before `connect` is called.

### 4.3 The extension module `oih`

On Android and iOS the app registers a Dimina extension module named `oih`,
reached with `wx.extBridge({ module: 'oih', event, data })`. Dimina Desktop
1.9.2 does not deliver extension events: its `registerApi` refuses `extBridge`.
There every event fails with `unsupported`, and the mini program must work
without it (the launch context is always in the query). `reach` of a device
on the local network does not need the event. A host that does receive a
native call for module `oih` answers it with the same events.

| Event | Data | Result |
| --- | --- | --- |
| `getContext` | | the launch context (4.1) |
| `rename` | `name` (≤ 60) | `{ name }`; the name is stored by the app |
| `showDeviceInfo` | | `{}`; the app shows its page with the details of the device |
| `openExternal` | `url` (http, https, mailto, tel) | `{ opened }`; the app asks the user first |
| `reach` | `port` (1–65535), a TCP port of this device | `{ host, port }`, where to connect. At most eight ports per launch, beyond `permissions.ports`. A cloud device is refused |
| `session` | | subscribed with `wx.extOnBridge`; never fires. The host ends the launch (5.3) when the container cancels it |

A failure calls `fail` with an `errMsg` of the form
`oih.<event>:fail <code>: <message>`. Codes: `bad_request`,
`permission_denied`, `unsupported`, `unknown_event`, `failed`.

Everything else is the standard `wx` API of Dimina: storage
(`wx.setStorage`, kept per appId), the clipboard, toasts, the title, closing
(`wx.exitMiniProgram`), and so on.

### 4.4 The link

Many devices are not one address: a hub talks to several hosts, a lamp
answers UDP from any port, a protocol starts with a broadcast or an mDNS
browse. For these the host runs a **link** for the launch: an HTTP/1.1
service on `127.0.0.1` that hands the gateway's network primitives to the
mini program, or the phone's own when the device is on the local network
(`lan`). The host does not interpret any device protocol on it. The address
and a token for this launch only are in `link` of the launch context;
[`sdk/link.js`](../sdk/link.js) is the client (API.md).

Every request carries `Authorization: Bearer <token>` (`CONNECT` may use
`Proxy-Authorization`). A connection carries one request; after `CONNECT`
and an upgrade (`datagram`, `ble`, `serial`) it is the channel. `OPTIONS` needs no token and
answers 204 with CORS headers.

| Request | Channel | Answer |
| --- | --- | --- |
| `CONNECT host:port` | `tcp` | `200`, then the bytes of a TCP connection to `host:port` in the gateway's network; with `OIH-TLS`, the plaintext of a TLS connection the host made on it (below). |
| `GET /v1/datagram` with `Upgrade: oih-datagram` | `datagram` | `101`, then datagram frames both ways: `[u16 N][family 4 or 6][address][u16 port][payload]`, big-endian, as the gateway protocol's `datagram`. One UDP socket per launch; broadcast and multicast targets work when the capability says so. |
| `GET /v1/datagram?listen=<group>:<port>` with `Upgrade: oih-datagram` | `datagram` | `101` with `OIH-Datagram-Listen: <group>:<port>`, then the same frames from the host to the mini program only: what is sent to that IPv4 multicast group (224.0.0.0/4) and port (for example Shelly CoIoT on `224.0.1.187:5683`). Frames from the mini program are read and dropped. Through a gateway (its `ListenMulticastUDP`) the source is not known and is `0.0.0.0` port `0`; on the phone's own network it is the sender. |
| `GET /v1/datagram?port=<1..65535>` with `Upgrade: oih-datagram` | `datagram` | `101` with `OIH-Datagram-Port: <port>`, then frames both ways on a socket bound to that local port (PROTOCOL `datagram` `bind`). `409` when the port is taken. `listen` and `port` together are `400`. An older app ignores `port` and omits the header; the SDK then fails with `unsupported` and closes. |
| `POST /v1/mdns`, `{ "type", "timeout" }` | `mdns` | `{ "services": [{ name, type, domain, hostname, port, text, ttl, addripv4, addripv6 }] }`. `timeout` in ms, 500 to 10000. |
| `GET /v1/gateway` | always | `{ gateway, lan, via, network, features, capabilities }`: the gateway's capability list (with parameters such as `datagram.broadcast`). |
| `GET /v1/config` | always | `{ "values": { name: value } }` |
| `GET`, `PUT`, `DELETE /v1/config/<name>` | always | `{ "value" }`; `PUT` takes `{ "value" }` and answers 204. |
| `GET /v1/devices` | always | `{ "devices": [record…] }`: the device records of this mini program. |
| `POST /v1/devices`, `{ "name", "room"?, "hints"? }` | always | `{ "device": record }`. The host picks the `id` (128 random bits in hex), sets `plugin` to this mini program and `gateway` to the gateway of this launch (`""` on the phone's own network); on the cloud route `gateway` is `""` and `via` is `cloud`. Other members of the body are ignored. |
| `GET /v1/devices/<id>` | always | `{ "device": record }`; 404 when there is none or it belongs to another mini program. |
| `PUT /v1/devices/<id>`, `{ "name"?, "room"?, "hints"? }` | always | `{ "device": record }`; only the members given are replaced. |
| `DELETE /v1/devices/<id>` | always | `{}`; the values of `?device=<id>` of this mini program go with it. |
| `GET /v1/random?n=<1..1024>` | always | `n` bytes (default 32) from the host's cryptographically secure generator, `application/octet-stream`. For containers without `wx.getRandomValues`. |
| `POST /v1/authorize`, `{ "url", "redirect"?, "timeout"? }` | always | `{ "id", "listening" }`: a vendor login in the system browser (below). |
| `GET /v1/authorize/<id>` | always | Waits up to 20 seconds: `{ "state": "waiting" }`, `{ "state": "done", "url" }` or `{ "state": "expired" }`. |
| `DELETE /v1/authorize/<id>` | always | `{}`; stops waiting. |
| `GET /v1/ble` with `Upgrade: oih-ble` | `ble` | `101`, then the frames of the gateway protocol's `ble` service both ways, passed through unchanged: `[u32 N][N bytes of a UTF-8 JSON object]`, big-endian, `N` from 1 to 65536 (scan, GATT connections, reads, writes, notifications). On the phone's own network the host serves the same frames from the phone's Bluetooth, only where it can give real addresses (Android). |
| `GET /v1/serial` | `serial` | `{ "ports": [{ name, description, manufacturer, serialNumber, vid, pid }] }`: the gateway's serial ports; `501` when the gateway cannot list them. |
| `GET /v1/serial?name=<port>&…` with `Upgrade: oih-serial` | `serial` | `101`, then the bytes of the opened port both ways. Parameters: `name`; `baudRate` (115200), `dataBits` (8, 5 to 8), `stopBits` (1 or 2), `parity` (`none`, `odd`, `even`), `rtscts`, `interCharacterTimeout` (ms, 0 to 25500), `minimumReadSize` (1, 0 to 255), and for RS-485 `rs485`, `rs485RtsHighDuringSend`, `rs485RtsHighAfterSend`, `rs485RxDuringTx`, `rs485DelayRtsBeforeSend`, `rs485DelayRtsAfterSend` (ms, 0 to 10000); flags are `true`, `false`, `1` or `0`. `502` when the gateway could not open the port. |

**TLS on `CONNECT`.** With the header `OIH-TLS: verify` or `OIH-TLS: insecure`
the host is a TLS client on the connection and the mini program reads and
writes plaintext. `verify` checks the chain against the system's roots and the
name; `insecure` accepts any certificate (devices with a self-signed one, such
as Hue bridges, Cast devices and TVs) and the mini program may compare the
certificate itself. Optional headers: `OIH-TLS-SNI` (the server name sent and
checked; default the `CONNECT` host, no SNI for an IP address), `OIH-TLS-ALPN`
(comma-separated protocols), and `OIH-TLS-Cert` with `OIH-TLS-Key` (a client
certificate chain and its private key, each the base64 of a PEM file; the
whole request head is at most 8 KiB). The `200` then carries
`OIH-TLS-Peer-Certificate` (the base64 of the peer's leaf certificate, DER)
and `OIH-TLS-ALPN` when one was chosen. A host with `link-tls` always sends
`OIH-TLS-Peer-Certificate` with a TLS `200`, through a gateway and on the
phone's own network alike (a handshake without a server certificate is a
`tls_handshake` failure), so a `200` without it comes from a host that
ignored `OIH-TLS`: close the connection before writing anything. A failed handshake answers `502` with
`{ "error", "code" }`, `code` being `tls_certificate` (the chain or the name
did not verify) or `tls_handshake` (anything else, including a timeout of 15
seconds). The channel is `tcp`; a mini program that needs this declares
`requires.host: ["link-tls"]`.

`/v1/config` stores JSON values of this mini program with the user's account,
so they follow the user to other phones; add `?device=<id>` for the values of
one device. Names are 1 to 64 of `A–Z a–z 0–9 . _ -`, not starting with `.`.
A value is at most 32 KiB, all values of a mini program at most 256 KiB.

A **device record** is a device the user added with this mini program. The
app lists the records with the user's other devices, on every phone of the
account, and opening one opens this mini program with `link.device` set to
its `id`, through the record's `gateway`, or on the cloud route when its
`via` is `cloud`:

```json
{
  "v": 1, "updated": 1765180800000,
  "id": "9c1f…", "plugin": "io.esphome.native-api", "name": "Living room light",
  "gateway": "<RunId>", "room": "",
  "hints": { "mdnsType": "_esphomelib._tcp", "instance": "living-light", "host": "192.168.1.20", "port": 6053 }
}
```

- `name` is 1 to 64 characters; spaces around it are dropped. `room` is free
  text, `""` for none. The user may rename a record or move it to another
  room in the app.
- `via` is `cloud` for a device reached through the internet (added on the
  cloud route); such a record has `gateway` `""` and is never matched with
  discovered devices. Other records have no `via`. A host keeps the members
  of a record it does not know (written by a newer host) when it changes the
  record, and a mini program ignores them.
- `hints` only find the device again, at most 4 KiB as JSON. The app shows a
  record as found when its hints match a device discovered right now:
  `mdnsType` and `instance`, or `host` and `port` (an address in the network
  of the record's gateway, or of the phone when `gateway` is `""`). Other
  members are the mini program's own. The mini program finds the device
  from them on every phone, so an address that changed is no problem when
  the mDNS name stays.
- Credentials do not belong in a record. Keep them with
  `/v1/config/<name>?device=<id>`, which only this mini program reads; they
  are removed with the record, also when the user removes it in the app.
  Credentials of a cloud account shared by several records (an API key, a
  user name and password, OAuth client and tokens) go in
  `/v1/config/account` (`account.<label>` for more than one account); the
  records' `hints` then name the account and the vendor's device id, never a
  secret.
- The records of a mini program take at most 256 KiB, counted apart from its
  values.

**The cloud route.** A launch whose `via` is `cloud` (a `setup` launch on
that route, or a record with `via` `cloud`) reaches the internet instead of
a local network: `CONNECT` goes from the phone to the address on the
internet, with the same TLS headers (cloud services are always
`OIH-TLS: verify`). The host refuses with 403 an address of the phone itself:
`localhost` and names under `.localhost`, loopback (`127.0.0.0/8`, `::1`,
also IPv4-mapped) and unspecified addresses, and a name that resolves only
to those. `datagram`, `mdns`, `ble` and `serial` answer 501. `gateway` is
`""` and `lan` is `false`. Which channels a mini program may use is still
`permissions.network`; it declares the services it talks to in
`permissions.internet`. A cloud mini program declares
`requires.host: ["link-cloud", "link-tls"]`.

**Vendor login (`/v1/authorize`).** For an OAuth 2.0 login the mini program
needs a browser and an address the vendor sends the browser back to. It
follows RFC 8252 (OAuth for native apps): the host opens `url` in the system
browser and, when `redirect` is given, listens on that loopback address for
the browser to come back.

- `url` is https, at most 4096 characters, without a fragment. `redirect` is
  `http://127.0.0.1:<port>/<path>` or `http://localhost:<port>/<path>` with
  a port from 1024 to 65535 and no query or fragment. `timeout` is in
  milliseconds, 1 to 900000, default 300000. Anything else is 400.
- The host listens first and then opens the browser. `listening` is `false`
  when there is no `redirect` or the port is taken; the login then ends as
  `expired`. 501 when the host cannot open a browser.
- When the browser comes to the redirect path, the host answers with a fixed
  page ("authorization finished, return to the app") and the result is
  `done` with `url`, the full address the browser came to, query included.
  Other paths (such as `/favicon.ico`) are 404.
- One login per launch at a time: a new `POST` makes the earlier one
  `expired`. A `done` or `expired` result is given once; then the `id` is 404.
- **Always offer to paste.** iOS suspends the app soon after the browser
  comes to the front, so the host may never see the redirect, and some
  vendors only accept a redirect address of their own. While it waits, the
  mini program shows a field where the user pastes the address the browser
  ended on; it takes the `code` from that itself and sends `DELETE`.
- The user brings the OAuth client (client id and secret registered with
  the vendor), as with Home Assistant's application credentials; mini
  programs and this repository contain no vendor secrets. Use PKCE (S256).
- The host does not ask the user first: it only opens the browser, whose
  address bar shows the vendor's page.

Errors are `{ "error": "…" }` with the status: 400 bad request, 401 wrong
token, 403 channel not declared in `permissions.network` (or an address of
the phone itself on the cloud route), 404 no such
resource, 413 too large (a value over 32 KiB, a device name over 64
characters, hints over 4 KiB), 426 upgrade missing, 501 not available for
this launch (no gateway, a gateway without the capability, `serial` on
the phone's own network, `ble` on the phone's own network of a phone that
gives no real Bluetooth addresses), 502 the gateway or the server failed,
507 the mini program's storage is full.

**Multicast listening** works when the capability list of `/v1/gateway`
has `multicast`: a gateway's `ListenMulticastUDP` (gateways of every
version have it unless they leave it out of their list), or the phone on its
own network. Otherwise, and on an iPhone (iOS lets an app receive multicast
only with an entitlement Apple grants), the answer is `501` with the reason
in `error`. `502` when the group cannot be joined: the port is taken on the
phone, or the gateway closed the stream within half a second (it does not
answer otherwise). Through a gateway each datagram is one write on a byte
stream; when the gateway is reached through the server, datagrams that
arrive together may reach the mini program as one.

**Host features.** Features for `requires.host`: `link` (this link),
`link-tls` (TLS on `CONNECT`), `link-ble` and `link-serial` (the `ble` and
`serial` channels), `link-multicast` (`listen`), `link-datagram-port` (`/v1/datagram?port=`), `link-random`
(`/v1/random`), `link-cloud` (`via`, `setup` launches and the cloud route),
`link-authorize` (`/v1/authorize`). The host lists the ones it has, without `link`, in
`features` of the context's `link` and of the `/v1/gateway` answer:
`"features": ["link-authorize", "link-ble", "link-cloud", "link-datagram-port", "link-multicast",
"link-random", "link-serial", "link-tls"]`. A feature says that the app knows the request; whether the
gateway of this launch has the hardware shows in `capabilities` (and in a
`501`). An older app that has the link has no `features`; it answers `ble`
and `serial` with 501, ignores `OIH-TLS`, so the connection would carry the
raw TLS bytes, and ignores `listen`, answering an ordinary datagram socket
without `OIH-Datagram-Listen`. A mini program chooses one of two ways:

- declare the feature in `requires.host` and use it: a host without it asks
  the user to update instead of opening the mini program;
- or leave it out, check `features` at run time (`link.supports('tls')` of
  `sdk/link.js`, false for everything in an app without `features`) and fall
  back, for example to plain MQTT on 1883 when TLS is missing, so the mini
  program still installs on older apps.

The link lives as long as the launch (5.3). A host may lack it — older apps
do, and a host may fail to start it — so a mini program checks `link` in the
context and asks the user to update otherwise, or declares
`requires.host: ["link"]` and lets the host ask.

## 5. Life cycle

### 5.1 Catalog

The catalog is `index.json` (see [`schema/index.schema.json`](../schema/index.schema.json),
`indexVersion` 2) next to the packages and icons it names, built by
`npm run build` from `plugins/` and published on the `dist` branch of this
repository. Every entry has the declaration verbatim, the appId and
versionCode, the path, size and SHA-256 of the package, the SHA-256 of the
source it was built from, and the icon.

A host fetches the index from a configurable list of addresses (mirrors of the
same catalog; the first that answers is used), caches it, and treats it as
untrusted input:

- an entry whose declaration has a higher `apiLevel` than the host is counted
  but not read (its declaration is in a format the host does not know);
- an entry that does not conform, or whose appId and versionCode are not the
  ones its declaration gives, is skipped without affecting the others;
- paths are relative paths without `..`;
- when no address can be reached, the host keeps what it has: installed mini
  programs keep working and keep matching.

### 5.2 Install, update, remove

- **Install.** Before the first installation the host shows the user who made
  the mini program and which permissions it asks for, and installs only after
  the user agreed. It downloads the package, checks its size and its SHA-256
  against the index, checks that the declaration and `config.json` inside are
  the id, appId and version the index promised, validates the package (3.3)
  and hands it to the container (`installMiniProgram` on Android and iOS, an
  unpacked directory for the desktop runtime). A package that fails any check
  is not installed, and nothing of it is left behind.
- **From a file.** A user (usually the author) can install a package directly;
  `npm run pack` makes one. The same checks apply, except the comparison with
  the index.
- **Update.** When the catalog has a higher version, the host updates before
  the next launch. If the new version asks for more permissions than the
  installed one, it asks the user first; if the user declines or the download
  fails, the installed version is used. The host never configures Dimina's own
  remote update (`updateManifestUrl`).
- **Remove.** Removing a mini program removes its package from the container
  and everything it stored.

### 5.3 Launch and end

1. The host checks `requires.txt`, `requires.host` and that the endpoint has
   an address.
2. It makes the endpoint and the ports of `permissions.ports` reachable (4.2)
   and starts the link (4.4).
3. It opens the entry page with the launch context (4.1).
4. The launch ends when the container destroys the mini program: on Android
   and iOS when it cancels the `session` subscription, on the desktop when
   the window is gone. The host then closes the mappings of 4.2 and the link
   with every connection it opened.

A launch belongs to one endpoint. Opening the same mini program for another
device first ends the running launch. Opening a device record (4.4) is a
launch with `match` `manual`. Its endpoint is the device the host found
through the record's gateway (or on the phone's own network when `gateway`
is `""`) that matches the record's hints; otherwise one made from the hints,
behind the record's gateway with `host` and `port` mapped like any other
port of 4.2 (`port` is 0 when that is not possible), or on the phone's own
network.

## 6. Security model

Mini programs are third-party code running inside the app, in a container the
app does not control in detail. Stated plainly:

What a mini program gets from the app:

- the launch context of the endpoint it was opened for, including the TXT
  record (for a `cloud` endpoint this includes the credentials the app uses for
  that device);
- addresses that lead to that device, and to the ports of the same device it
  declared in `permissions.ports`;
- the events of 4.3. Opening a link outside the app needs the user's
  confirmation each time;
- with `permissions.network`, the channels of the link (4.4) on the network
  of the endpoint's gateway: any host of that network, not only the device,
  because hubs and protocols with discovery need it. The user sees this
  before installing;
- its own values in the account's configuration (4.4) and the device records
  it added, and no one else's;
- on the cloud route, TCP to addresses on the internet, never to the phone
  itself (4.4);
- with `/v1/authorize`, the system browser opened at an https address, and
  the address the browser comes back to on the loopback port it named. The
  browser keeps its cookies and passwords; the mini program sees only that
  address.

What it never gets from the app: the account, the tokens, the other devices
of the account, other mini programs or their storage (Dimina keeps storage
and files per appId; the link keeps configuration and device records per
mini program).

What the container does **not** enforce: Dimina has no list of allowed
addresses. A mini program can send requests to any address its device can
reach — other hosts of the local network, the internet. `permissions.internet`
is a declaration for the user and for review, not a barrier. An address the
user typed in (an MQTT broker, a server of their own) may be connected to
without appearing in `permissions.internet`; the origins there are the ones
the mini program itself chose. Therefore:

- **Review.** Every mini program in the catalog was read by a maintainer
  ([CONTRIBUTING.md](../CONTRIBUTING.md)), who checks that it talks only to
  its device, to the origins it declares and to addresses the user entered. Packages are identified by their
  SHA-256, and a published version never changes.
- **Consent.** The host shows the author and the declared permissions before
  the first installation and before an update that asks for more.
- **Packages from a file** were not reviewed by anyone; the host says so
  before installing one.

Install only what you would trust with the device and with your network.

## 7. Versions

- `apiLevel` is an integer. A host runs mini programs whose `apiLevel` is not
  higher than its own and not lower than the lowest level it still supports
  (the app supports level 2 only), and says "needs a newer version of the app"
  for the newer ones.
- Within a level only additions are made that an older host of the same level
  can ignore: optional members of the declaration, members of the launch
  context, events of the extension module. A mini program that uses a later
  addition must cope with its absence (the event fails with `unknown_event`).
- Anything else — a new required member, a changed meaning, a declaration that
  used to be invalid becoming valid in a way an old host would mishandle —
  raises the level, with a schema of its own.
- The index has its own `indexVersion`.
- The version of a mini program is `major.minor.patch` and only ever grows.
  Changing the source of a published mini program without raising its version
  is refused by `npm run build`.

## 8. Submitting

Mini programs are submitted to this repository by pull request, one directory
`plugins/<id>/` per mini program. [CONTRIBUTING.md](../CONTRIBUTING.md) has the
rules and what reviewers look at; `npm run validate` checks everything that
can be checked mechanically, and the same check runs on every pull request.
