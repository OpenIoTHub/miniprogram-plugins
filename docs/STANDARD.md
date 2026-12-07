# The OpenIoTHub plugin standard, apiLevel 1

This document defines what a **mini program plugin** for the OpenIoTHub app is,
how the app decides which plugin opens a device, what a mini program receives
when it is opened, and what it can and cannot do. Together with
[`schema/manifest.schema.json`](../schema/manifest.schema.json),
[`schema/index.schema.json`](../schema/index.schema.json) and the conformance
cases in [`tests/fixtures/manifest_cases.json`](../tests/fixtures/manifest_cases.json)
it is normative: the app and the tools of this repository implement it, and
both run the same conformance cases.

The words *must*, *must not* and *may* are requirements on a host (the app, or
the development host of this repository) or on a mini program, as the sentence
says.

## 1. Plugins

The app opens a device or a service with a **plugin**. There are two kinds:

| | Native plugin | Mini program plugin |
| --- | --- | --- |
| Written in | Dart / Flutter, inside the app | HTML, CSS and JavaScript |
| Distributed | with a release of the app | as a package (zip), listed in the catalog built from this repository |
| Written by | the maintainers of the app | anyone; submitted by pull request |
| Runs | as a page of the app | in a sandboxed web view, talking to the app through a session |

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

- keys are written in lower case in the manifest and are compared without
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
2. **Then the mDNS type.** If no TXT rule matches, the plugin that owns the
   mDNS type of the endpoint is used.
3. **Otherwise no plugin.** The app shows its generic device page.

What the device says about itself (TXT) is more specific than its type, which
is why TXT comes first.

A model or an mDNS type has **one owner**. Claims are processed in
registration order (the order of 1.iii), and a claim on something that already
has an owner has no effect. Consequently:

- a mini program can never take a model or an mDNS type away from a native
  plugin. The names native plugins own are listed in
  [`reserved.json`](../reserved.json), and the tools of this repository refuse
  a mini program that claims one of them;
- a mini program whose id equals the id of a native plugin is not registered at
  all;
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

## 3. The package

A mini program is a directory, distributed as a zip of that directory with
`manifest.json` at its root.

- **File names.** Every path in a package is made of segments of ASCII letters,
  digits, `.`, `_` and `-`, separated by `/`. No segment starts with a dot, the
  segment `_oih` is reserved for the host, and a path is at most 255
  characters. A host must refuse a package that contains any other path; links
  are refused too. (This is what makes it impossible for a package to write or
  read outside its own directory.)
- **Limits.** A host must refuse a zip larger than 16 MiB, or one that unpacks
  to more than 64 MiB or more than 2000 files. Mini programs submitted to this
  repository are limited to 8 MiB and 500 files.
- **Entry page.** `entry` (default `index.html`) must be in the package.
- **Icon.** `icon`, when given, must be in the package and be a PNG. This
  repository requires a square icon of 96 to 512 pixels and at most 100 KiB.

### 3.1 The manifest

`manifest.json` must conform to
[`schema/manifest.schema.json`](../schema/manifest.schema.json). A summary:

| Member | Required | Meaning |
| --- | --- | --- |
| `apiLevel` | yes | `1`. The level of this standard the mini program is written for. |
| `id` | yes | Reverse-domain name under a domain you control, lower case, at most 100 characters: `com.example.devices.plug`. Also the default model (2.1). |
| `version` | yes | `major.minor.patch`, digits only. |
| `name` | yes | At most 60 characters; a string, or one string per language tag (`{"en": "…", "zh": "…", "zh-TW": "…"}`). |
| `author` | yes | `{ "name", "email"?, "url"? }`. |
| `description` | this repository | At most 500 characters; string or per language. |
| `license` | this repository | SPDX identifier. |
| `icon` | this repository | Path of a PNG in the package. |
| `homepage` | no | http(s) address. |
| `category` | no | `device`, `service` (default) or `tool`. Only groups lists. |
| `entry` | no | Path of the page to open, default `index.html`. |
| `match.mdnsTypes` | no | Way 1. Up to 16 types such as `_example-plug._tcp`. |
| `match.txt` | no | Way 2. Up to 32 TXT rules besides the built-in one. |
| `match.openWith` | no | Way 3. `{ "ports"?: [..], "protocols"?: ["tcp"], "order"?: 100 }`. Present (even empty) means: list me under *Open with*. |
| `requires.txt` | no | TXT keys the endpoint must have. |
| `permissions.ports` | no | `true` to reach other ports of the same device. |
| `permissions.internet` | no | Up to 16 origins on the internet: `https://api.example.com`, `wss://*.example.com`. |

"this repository" means: optional in the standard (a package you install from
a file may leave it out), required for a submission.

**Unknown members.** A host ignores members of the manifest that this level
does not define. The validator of this repository reports them, because an
unknown member in a submission is almost always a typo.

**Numbers.** Where the schema asks for an integer, `1.0` is an integer: many
JSON parsers cannot tell `1` from `1.0`.

## 4. The session

Every time a mini program is opened, the host creates a **session** for this
one mini program and this one endpoint, and ends it when the page is closed.
The session is an HTTP server on the loopback address; everything the mini
program does goes through it.

```
http://127.0.0.1:<port>/<token>/                the files of the package
                               /_oih/sdk.js          the SDK with the launch context
                               /_oih/context         the launch context as JSON
                               /_oih/api/<method>    host methods (POST, JSON)
                               /_oih/http[@port]/…   reverse proxy to the device, HTTP
                               /_oih/https[@port]/…  the same over HTTPS
                               /_oih/ws[@port]/…     WebSocket proxy (wss likewise)
                               /_oih/tcp[@port]      WebSocket ⇄ TCP connection to the device
                               /_oih/udp[@port]      WebSocket ⇄ UDP datagrams to the device
```

`<port>` and `<token>` are different in every session; the token has 128
random bits. The host opens `<base><entry>` in the web view.

A mini program must load the SDK from the host with a relative address
(`<script src="_oih/sdk.js"></script>` from a page at the root of the package)
and must not ship a copy of it. It should use the SDK ([API.md](API.md))
instead of the paths above; the paths are what the SDK uses.

### 4.1 The launch context

The parameters a mini program is initialised with. `oih.context` in the SDK,
`GET _oih/context` as JSON.

| Member | Meaning |
| --- | --- |
| `apiLevel` | Level of the standard the host implements. |
| `baseUrl` | `http://127.0.0.1:<port>/<token>/`. |
| `plugin` | `{ id, version }` of the running mini program. |
| `match` | How the endpoint was mapped to this mini program: `mdnsType`, `txt` or `manual`. |
| `endpoint.id` | Stable identifier of the device or service. |
| `endpoint.name` | Display name, including a name the user gave it. |
| `endpoint.model` | `model` of the TXT record, or `null`. |
| `endpoint.mdnsType` | mDNS service type, or `null`. |
| `endpoint.origin` | `lan` (found on the local network), `tunnel` (behind a gateway), `cloud` (a device of the account, reached through the cloud MQTT server). |
| `endpoint.protocol` | `tcp` or `udp`: the transport protocol of the port. |
| `endpoint.host`, `endpoint.port` | The address the app connects to. For `tunnel` this is a port of the app on `127.0.0.1` that leads to the device. |
| `endpoint.remoteHost`, `endpoint.remotePort` | For `tunnel`: the address of the device in the gateway's network. Otherwise `null`. |
| `endpoint.txt` | The TXT record. For `cloud` it holds what the app itself uses to reach the device through the MQTT server, including the device's credentials there. |
| `permissions` | `{ ports, internet }` as granted. |
| `app` | `{ name, version, platform, locale }`. `platform` is `android`, `ios`, `macos`, `windows`, `linux`, or `dev` in the development host. |
| `theme` | `dark` and the colours of the app as `#rrggbb`: `primary`, `onPrimary`, `primaryContainer`, `onPrimaryContainer`, `secondaryContainer`, `onSecondaryContainer`, `background`, `surface`, `surfaceVariant`, `onSurface`, `onSurfaceVariant`, `outline`, `error`, `onError`. |

A host may add members; a mini program must ignore members it does not know.

### 4.2 Reaching the device

- `_oih/http/<path>` forwards the request to `http://<endpoint>/<path>` with
  method, headers, query and body, and streams the answer back. `Origin` and
  `Referer` are not forwarded. Redirects of the device to itself and the paths
  of its cookies are rewritten so that they stay inside the session. The
  device's own `Content-Security-Policy` and `X-Frame-Options` are replaced by
  the policy of the session. `_oih/https/…` does the same over TLS; the
  certificate of the device is not verified (devices use self-signed
  certificates, and the user chose this device).
- `_oih/ws/<path>` and `_oih/wss/<path>` proxy a WebSocket of the device,
  including sub-protocols and close codes.
- `_oih/tcp` is a WebSocket whose messages are written to a TCP connection to
  the device, and what the device sends arrives as binary messages. The host
  accepts the WebSocket first and then connects; close code `1000` means the
  device closed the connection, `4500` that it could not be connected, `4501`
  a connection error; the close reason says more.
- `_oih/udp` is a WebSocket where one message is one datagram. Only datagrams
  from the device's address and port come back.
- `@<port>` after the kind (`_oih/http@8080/…`, `_oih/tcp@23`) selects another
  port **of the same device**. This needs `permissions.ports`; without it the
  host answers 403 with the error `permission_denied`. For a tunnelled
  endpoint the port number is the device's (`endpoint.remotePort` is the
  endpoint itself) and the host asks the gateway for a mapping; other UDP
  ports of a tunnelled device are not available (`unsupported`).
- When the device does not answer, the proxies answer 502 with the error
  `unreachable`.

### 4.3 Host methods

`POST _oih/api/<method>` with a JSON object as the body. The answer is always
JSON: `{ "ok": true, "result": … }` or
`{ "ok": false, "error": { "code", "message" } }` with a matching HTTP status.

| Method | Arguments | Result |
| --- | --- | --- |
| `ui.setTitle` | `title` (≤ 80) | `null` |
| `ui.toast` | `message` (≤ 300), `error?` | `null` |
| `ui.close` | | `null`; the page is closed |
| `ui.copy` | `text` (≤ 100 000) | `null` |
| `ui.showDeviceInfo` | | `null`; the app shows its page with the details of the device |
| `ui.openExternal` | `url` (http, https, mailto, tel) | `{ opened }`; the app asks the user first |
| `device.rename` | `name` (≤ 60) | `{ name }`; the name is stored by the app |
| `device.reach` | `port` | `{ port }`; makes sure another port can be reached (needs `permissions.ports`) |
| `storage.get` | `key`, `scope?` | `{ value }` (`null` when absent) |
| `storage.set` | `key`, `value`, `scope?` | `null` |
| `storage.remove` | `key`, `scope?` | `null` |
| `storage.keys` | `scope?` | `{ keys }` |
| `storage.clear` | `scope?` | `null` |

`scope` is `plugin` (default; shared by every device this mini program opens)
or `device` (separate for every endpoint id). Keys have 1 to 120 characters,
values are any JSON, and a mini program stores at most 1 MiB in total
(`quota_exceeded`). Web storage of the page itself (`localStorage`, cookies,
IndexedDB) does not survive, because the origin of the page is different in
every session; use these methods.

Error codes: `bad_request`, `permission_denied`, `unknown_method`,
`unsupported`, `quota_exceeded`, `unreachable`, `failed`. A request body may
have at most 2 MiB.

## 5. Life cycle

### 5.1 Catalog

The catalog is `index.json` (see [`schema/index.schema.json`](../schema/index.schema.json))
next to the packages and icons it names, built by `npm run build` from
`plugins/` and published on the `dist` branch of this repository. Every entry
has the manifest verbatim, the path, size and SHA-256 of the zip, and the icon.

A host fetches the index from a configurable list of addresses (mirrors of the
same catalog; the first that answers is used), caches it, and treats it as
untrusted input:

- an entry whose manifest has a higher `apiLevel` than the host is counted but
  not read (its manifest is in a format the host does not know);
- an entry that does not conform is skipped without affecting the others;
- paths are relative paths without `..`;
- when no address can be reached, the host keeps what it has: installed mini
  programs keep working and keep matching.

### 5.2 Install, update, remove

- **Install.** Before the first installation the host shows the user who made
  the mini program and which permissions it asks for, and installs only after
  the user agreed. It downloads the zip, checks its size and its SHA-256
  against the index, checks that the manifest inside is the id and version the
  index promised, validates the package (section 3) and unpacks it into a
  directory of its own. A package that fails any check is not installed, and
  nothing of it is left behind.
- **From a file.** A user (usually the author) can install a zip directly;
  `npm run pack` makes one. The same checks apply, except the comparison with
  the index.
- **Update.** When the catalog has a higher version, the host updates before
  the next launch. If the new version asks for more permissions than the
  installed one, it asks the user first; if the user declines or the download
  fails, the installed version is used.
- **Remove.** Removing a mini program deletes its package and everything it
  stored.

### 5.3 Launch and end

1. The host checks `requires.txt` and that the endpoint has an address.
2. It starts the session and opens the entry page.
3. The page loads `_oih/sdk.js`; from then on `oih` is there, synchronously,
   with the launch context. There is no further handshake.
4. When the user leaves the page, or the mini program calls `ui.close`, the
   host ends the session: the server stops and every connection made through
   it is closed. Calls that arrive afterwards fail.

A session belongs to one launch. Opening the same mini program for another
device, or again for the same device, is another session with another origin.

## 6. Security model

Mini programs are third-party code running inside the app. The rule is: **a
mini program can reach what its session grants, and nothing else.**

What it can reach:

- the files of its own package;
- the endpoint it was opened for, through the session and directly;
- other ports of the same device, only with `permissions.ports`;
- the origins listed in `permissions.internet`, for requests, WebSockets,
  images and media. Scripts and styles always come from the package;
- its own storage (4.3) and the host methods. Opening a link outside the app
  needs the user's confirmation each time.

What it cannot reach:

- other devices of the user, other hosts of the local network, or anything
  else on the internet;
- the account, the tokens, the list of devices or any other data of the app;
- other mini programs, their storage or their sessions: every session has its
  own origin, and cookies of a device are confined to the session;
- the main frame cannot navigate away from the session, and no new windows are
  opened.

How this is enforced:

- **By the session server.** It forwards only to the device of the session,
  and to other ports only with the permission. It serves only files that a
  package can contain. It listens on the loopback address only; requests must
  carry the token, must name the loopback address as their host (a name that
  merely resolves to it is refused), and a request that says it comes from
  another origin (`Origin`) is refused. So neither another app that finds the
  port nor a web page in a browser on the same machine can use a session.
- **By the web view,** through the `Content-Security-Policy` that every answer
  of the session carries: `default-src 'self' 'unsafe-inline' 'unsafe-eval'
  data: blob:`, `connect-src` / `img-src` / `media-src` limited to the session,
  the endpoint and the declared origins, `frame-src` limited to the session
  and the endpoint, `object-src 'none'`, `base-uri 'self'`,
  `form-action 'self'`.
- **By review.** Every mini program in the catalog was read by a maintainer
  ([CONTRIBUTING.md](../CONTRIBUTING.md)), packages are identified by their
  SHA-256, and a published version never changes.

Known limits, stated plainly:

- Inline scripts and `eval` are allowed inside a package. The policy protects
  the user from the mini program reaching out; it does not protect a mini
  program from its own mistakes (for example inserting text from a device as
  HTML).
- The limit on direct connections is enforced by the web view. On a platform
  where the app has no embedded web view (Linux) the session is opened in the
  system browser, which enforces the same policy.
- A mini program that is matched to a device sees that device's TXT record and
  can talk to it without limits. For a `cloud` endpoint this includes the
  credentials the app uses for that device. Install only what you would trust
  with the device.
- A package installed from a file was not reviewed by anyone.

## 7. Versions

- `apiLevel` is an integer. A host runs mini programs whose `apiLevel` is not
  higher than its own, and says "needs a newer version of the app" for the
  others.
- Within a level only additions are made that an older host of the same level
  can ignore: optional members of the manifest, members of the launch context,
  host methods. A mini program that uses a later addition must cope with its
  absence (`oih.call` rejects with `unknown_method`).
- Anything else — a new required member, a changed meaning, a manifest that
  used to be invalid becoming valid in a way an old host would mishandle —
  raises the level, with a schema of its own.
- The index has its own `indexVersion`. Entries of every level are listed in
  the same index, so that an old app keeps reading it.
- The version of a mini program is `major.minor.patch` and only ever grows.
  Changing a published mini program without raising its version is refused by
  `npm run build`.

## 8. Submitting

Mini programs are submitted to this repository by pull request, one directory
`plugins/<id>/` per mini program. [CONTRIBUTING.md](../CONTRIBUTING.md) has the
rules and what reviewers look at; `npm run validate` checks everything that
can be checked mechanically, and the same check runs on every pull request.
