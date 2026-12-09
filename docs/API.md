# The helper: `oih.js` (apiLevel 2)

A mini program is a standard WeChat-style mini program running in the
[Dimina](https://github.com/didi/dimina) container; everything it does goes
through the `wx` API of Dimina
([API reference](https://github.com/didi/dimina/blob/main/docs/API-Reference.md)).
What the OpenIoTHub app adds is the **launch context** (which device you were
opened for, and how to reach it) and a few events of its extension module.
[`sdk/oih.js`](../sdk/oih.js) wraps both.

Copy `sdk/oih.js` into your mini program, unchanged (the validator checks
that every `oih.js` in a submission is the current one), and require it:

```js
// app.js
const oih = require('./utils/oih.js');

App({
  onLaunch(options) {
    oih.init(options);           // reads the launch context from options.query
  },
});
```

```js
// pages/index/index.js
const oih = require('../../utils/oih.js');

Page({
  data: { name: '', theme: '' },
  onLoad(query) {
    oih.init(query);             // also works here; the second call reuses the context
    this.setData({ name: oih.endpoint.name, theme: oih.themeStyle() });
  },
});
```

Types for editors and TypeScript are in [`sdk/oih.d.ts`](../sdk/oih.d.ts).
What the host does behind each call is defined in
[STANDARD.md](STANDARD.md#4-the-launch).

`oih.init` throws an error with the code `no_context` when the query has no
context (the mini program was not opened by the app). `oih.ready(options)` is
the asynchronous form: when the query is empty it asks the app
(`getContext`, Android and iOS only).

## The launch context

```js
oih.apiLevel            // 2
oih.context             // everything the host handed over, see STANDARD.md 4.1
oih.endpoint            // shorthand for oih.context.endpoint
oih.locale              // language of the app, e.g. "zh-CN"
```

```js
const { name, host, port, protocol, origin, model, mdnsType, txt } = oih.endpoint;
oih.context.match        // "mdnsType" | "txt" | "manual", or "zeroconf" | "ssdp" | "broadcast"
                         // when one of your discovery rules found the device (STANDARD.md 4.1)
oih.context.permissions  // { ports: [], internet: [] }
oih.context.ports        // { "8081": { host, port } }: other ports, ready to use
```

`host` and `port` are where you connect. For a device behind a gateway on the
other side of the world they are a port of the app on `127.0.0.1`; the app
keeps it open while your mini program runs.

## `oih.device`: the device you were opened for

### HTTP

```js
const status = await oih.device.json('/api/status');

await oih.device.json('/api/switch', {
  method: 'POST',
  header: { 'content-type': 'application/json' },
  data: { on: true },
});

const result = await oih.device.request('/snapshot.jpg', { responseType: 'arraybuffer' });
const src = oih.device.url('/snapshot.jpg');               // for <image src="{{src}}">
```

- `oih.device.url(path, options?)` is the address of `path` on the device.
- `oih.device.request(path, init?, options?)` is `wx.request` against the
  device and resolves with its result `{ statusCode, header, data }`. `init`
  takes the members of `wx.request` (`method`, `data`, `header`, `timeout`,
  `dataType`, `responseType`).
- `oih.device.json(path, init?, options?)` also parses the JSON body and
  rejects with an error whose `code` is `http_<status>` when the status is not
  2xx.

`options` is `{ https?: boolean, port?: number }`.

### WebSocket

```js
const socket = oih.device.webSocket('/events');           // ws:// over TCP
socket.onOpen(() => socket.send({ data: 'hello' }));
socket.onMessage(({ data }) => console.log(data));        // string or ArrayBuffer
socket.onClose(({ code, reason }) => {});
socket.close({ code: 1000 });
const secure = oih.device.webSocket('/events', { tls: true, protocols: ['v1'] });
```

The containers open only `wss://` with `wx.connectSocket`, and devices on
the local network rarely have a certificate. So without `tls` the helper
speaks WebSocket (RFC 6455) itself over `wx.createTCPSocket`. The object it
returns has the events and methods of a wx `SocketTask` (`onOpen`,
`onMessage`, `onError`, `onClose`, `send`, `close`) and a `readyState`.
Messages are limited to 16 MiB; pings are answered. With `tls: true` the
result is the container's own `wx.connectSocket` task to `wss://`; it throws
an `unsupported` error when the container cannot open it.

### Raw TCP

```js
const tcp = oih.device.tcp();                 // wx.createTCPSocket(); connects after this task
tcp.onConnect(() => tcp.write('status\n'));
tcp.onMessage(({ message }) => {
  const bytes = new Uint8Array(message);      // an ArrayBuffer
});
tcp.onClose(() => {});
tcp.onError(({ errMsg }) => {});
```

TCP is a stream: one `write` is not one message for the device, and what
arrives may be split or joined differently.

### UDP

```js
const udp = oih.device.udp();                 // wx.createUDPSocket(), bound to a free port
udp.socket.onMessage(({ message, remoteInfo }) => { /* one datagram */ });
udp.send(new Uint8Array([0x01, 0x02]).buffer);
udp.close();
```

### Other ports of the same device

Declare them in `oih.plugin.json`:

```json
"permissions": { "ports": [8081] }
```

and pass `port` to any of the calls above:

```js
const tcp = oih.device.tcp({ port: 8081 });
const page = oih.device.url('/', { port: 8081 });
const { host, port } = oih.device.address({ port: 8081 });
```

`port` is always the port number on the device. A port that is not declared,
or that the app could not make reachable, fails with `permission_denied`.

### Another port, chosen while running

```js
const web = await oih.device.reach(8080);   // { host, port } to connect to
const page = `http://${web.host}:${web.port}/`;
```

`8080` is the port on the device. For a device on the local network the
result is that device's address and `8080`, and the app is not asked. For a
device behind a gateway the app maps the port and returns the address on
`127.0.0.1`; at most eight such ports stay open until the mini program exits.
A cloud device rejects with `permission_denied`. After `reach`, `address`,
`url`, `request`, `tcp` and the others accept that port too.

On Dimina Desktop 1.9.2 the extension event is not delivered, so `reach` of a
tunnelled device rejects with `unsupported`. Show that; do not leave a blank
page. A device on the local network still works.

### Renaming

```js
const name = await oih.device.rename('Desk lamp');   // stored by the app, shown in its lists
```

## `oih.ui`

```js
await oih.ui.setTitle('Desk lamp');                  // wx.setNavigationBarTitle
await oih.ui.toast('Saved');                         // wx.showToast
await oih.ui.toast('The device does not answer', { error: true });
await oih.ui.copy(text);                             // wx.setClipboardData
await oih.ui.close();                                // wx.exitMiniProgram
await oih.ui.showDeviceInfo();                       // the app's page with the details of the device
const opened = await oih.ui.openExternal('https://example.com/manual');  // asks the user first
```

`showDeviceInfo`, `openExternal`, `oih.device.rename` and `reach` of a
tunnelled device use the extension module. Dimina Desktop 1.9.2 does not
deliver it: there they reject with `unsupported`.

## `oih.storage`

```js
await oih.storage.set('unit', 'celsius');        // for the whole mini program
const unit = await oih.storage.get('unit');      // null when absent
await oih.storage.remove('unit');
const keys = await oih.storage.keys();
await oih.storage.clear();

await oih.storage.device.set('lastScene', 3);    // the same API, separate for every device
```

This is `wx.setStorage` with the keys prefixed (`p:<key>` and
`d:<endpoint id>:<key>`); you may use the `wx` storage API directly as well.
Dimina keeps storage per mini program; it is removed when the mini program is
uninstalled.

## Language and appearance

```js
const title = oih.localize({ en: 'Brightness', zh: '亮度', 'zh-TW': '亮度' });
```

`oih.localize` picks the text for the language of the app: the exact tag,
traditional Chinese before simplified Chinese, then the same language.
A language that does not match shows English. `sdk/i18n.js` (copied next to
`oih.js`) adds the app's other languages for known English strings, so a call
site only has to write `en` and `zh`. A string you pass yourself always wins
over that table.

`oih.themeStyle()` returns the colours of the app as CSS variables. Put it on
the outermost view of a page and use the variables in WXSS:

```html
<view class="page" style="{{theme}}">…</view>
```

```css
.page   { background: var(--oih-background); color: var(--oih-on-surface); min-height: 100vh; }
.card   { background: var(--oih-surface); }
button  { background: var(--oih-primary); color: var(--oih-on-primary); }
.muted  { color: var(--oih-on-surface-variant); }
```

`--oih-primary`, `--oih-on-primary`, `--oih-primary-container`,
`--oih-on-primary-container`, `--oih-secondary-container`,
`--oih-on-secondary-container`, `--oih-background`, `--oih-surface`,
`--oih-surface-variant`, `--oih-on-surface`, `--oih-on-surface-variant`,
`--oih-outline`, `--oih-error`, `--oih-on-error`.

## Errors

Calls reject with an `Error` whose `name` is `OihError` and whose `code` is
one of:

| Code | Meaning |
| --- | --- |
| `no_context` | The mini program was not opened by the app, or `oih.init` was not called. |
| `bad_context` | The launch context cannot be read. |
| `bad_request` | An argument is missing or wrong. |
| `permission_denied` | The declaration does not list the port, or the app refused. |
| `unreachable` | The device (or the port) cannot be reached. |
| `unsupported` | Not possible in this container, e.g. an extension event on the desktop. |
| `unknown_event` | The app does not know this event (it implements an older revision). |
| `failed` | Anything else; the message says more. |
| `http_<status>` | Only from `oih.device.json`: the device answered with this status. |

`oih.call(event, data)` calls an event of the extension module by name; use it
to try an event that a later revision of the standard added and catch
`unknown_event`.

## The link: `link.js`

For devices that are more than one address — hubs, UDP protocols, devices
found by a broadcast or an mDNS browse — copy [`sdk/link.js`](../sdk/link.js)
next to `oih.js`. It is the client of the host's link
([STANDARD.md 4.4](STANDARD.md#44-the-link)): TCP to any host of the
gateway's network (with TLS made by the app), a UDP socket on the
gateway and its multicast groups, its Bluetooth LE and serial ports, mDNS browsing, values
stored with the user's account, the devices the user added with your
mini program, a vendor login in the system browser and, on the cloud route,
TCP to the internet. Declare the channels you use:

```json
{
  "permissions": { "network": ["tcp", "datagram", "mdns"] },
  "requires": { "host": ["link"] }
}
```

```js
const oih = require('../../utils/oih.js');
const link = require('../../utils/link.js').of(oih.context);

if (!link.available) {
  // An app older than the link, or the link did not start: ask to update.
}

// TCP to a host of the gateway's network, shaped like wx.createTCPSocket().
const socket = link.tcp('192.168.1.20', 6053);
socket.onConnect(() => socket.write(hello));
socket.onMessage(({ message }) => { /* ArrayBuffer */ });
socket.onError(({ errMsg, code }) => {});
socket.onClose(() => {});

// One UDP socket for the launch; answers come back with their source.
const udp = await link.datagram();
udp.onMessage(({ host, port, family, data }) => { /* data: ArrayBuffer */ });
const { capabilities } = await link.info();
const datagram = capabilities.find((c) => c.id === 'datagram') || {};
if (datagram.broadcast) udp.send('255.255.255.255', 9999, probe);
udp.close();

// mDNS on the gateway's network.
const found = await link.mdns('_esphomelib._tcp', { timeout: 2000 });

// Values of this mini program, synced with the user's account.
await link.config.set('identity', { key: 'abc' });
const identity = await link.config.get('identity');      // null when not set
await link.config.device('lamp-1').set('psk', '…');      // per device

// Device records: the app lists them with the user's devices on every phone.
const lamp = await link.devices.add({
  name: 'Living room light',
  hints: { mdnsType: '_esphomelib._tcp', instance: 'living-light', host: '192.168.1.20', port: 6053 },
});
await link.config.device(lamp.id).set('psk', '…');       // credentials stay in config
await link.devices.update(lamp.id, { room: 'Living room' });

// Opened from the device list: find the device again from its hints.
if (link.device) {
  const record = await link.devices.get(link.device);     // null when it is gone
  const found = await link.mdns(record.hints.mdnsType);
}
await link.devices.remove(lamp.id);                      // with config.device(lamp.id)
```

| Member | |
| --- | --- |
| `available` | `false` when the context has no `link`; every call then fails with `unsupported`. |
| `gateway`, `lan`, `network` | From the context: the gateway of the launch, whether the device is on the phone's own network, the channels allowed. |
| `via` | `'cloud'` on the cloud route (see below), `'local'` otherwise (also in an app older than the cloud route). |
| `has(channel)` | Whether `network` lists the channel. Using one it does not list fails with `forbidden`. |
| `supports(feature)`, `features` | Whether the app knows a feature of the link: `'tls'`, `'ble'`, `'serial'`, `'multicast'`, `'random'`, `'datagram-port'`, `'cloud'`, `'authorize'` (or `'link-tls'` …, the `requires.host` names). Answered at once from the launch context; `false` for everything in an app older than the feature list. `features` is the list itself. |
| `info()` | `{ gateway, lan, via, network, features, capabilities }` from the link. |
| `random(n)` | A `Uint8Array` of `n` (1–1024) bytes from the app's secure generator. Needs no channel. The Dimina containers have no `wx.getRandomValues` and their engines no Web Crypto, so `libs/crypto` seeds itself from here (`crypto.random.ready(link)`, see its README). |
| `authorize({ url, redirect, timeout })` | A vendor login in the system browser (see below). Resolves with `{ id, listening, wait(), cancel() }`. Needs `supports('authorize')`. |
| `tcp(host, port, { tls })` | A socket like `wx.createTCPSocket()`, connected through `CONNECT`. `onConnect` fires when the device accepted; a refusal arrives as `onError` with a `code`. Writes before that are queued. With `tls` the app makes the TLS connection and you read and write plaintext (see below). |
| `datagram()` | `{ send(host, port, data), onMessage, onClose, close() }`. `host` is an IPv4 or IPv6 address. |
| `datagram({ listen })` | Receives what is sent to an IPv4 multicast group, `listen: '224.0.1.187:5683'`; no `send` (see below). `requires.host: ["link-multicast"]`. |
| `datagram({ port })` | Binds that local UDP port (1–65535), so a device that answers a fixed port (Govee on 4002) is heard. `channel.port` is that port. `listen` and `port` together fail. Declare `link-datagram-port` only when the mini program cannot work without it; otherwise check `link.supports('datagram-port')` and fall back. |
| `ble()` | The gateway's Bluetooth LE, or the phone's own on its network (Android only): scan, GATT connections, reads, writes and notifications (see below). `requires.host: ["link-ble"]`. |
| `serial.list()`, `serial.open(name, options)` | The gateway's serial ports, and a channel on one (see below). `requires.host: ["link-serial"]`. |
| `mdns(type, { timeout })` | The services found, `timeout` in ms (500–10000, default 3000). |
| `config` | `get(name)`, `all()`, `set(name, value)`, `remove(name)`, and `device(id)` with the same four. |
| `device` | The `id` of the device record this launch was opened from, or `''`. |
| `devices` | `list()`, `add({ name, room, hints })`, `get(id)` (`null` when there is no such record), `update(id, { name, room, hints })` (only the members given), `remove(id)` (also the values of `config.device(id)`). A record is `{ v, updated, id, plugin, name, gateway, room, hints }`, with `via: 'cloud'` when it was added on the cloud route; the host picks `id`, `plugin`, `gateway` and `via`. Ignore members you do not know: a newer app may add some. |

**Adding a device without discovery.** Declare `setup` (`["local"]`,
`["cloud"]` or both) and the app lists the mini program under *Other device*.
It is then opened with `oih.context.match === 'setup'`, an endpoint without an
address and `link.device === ''`. Ask for the address (local) or the account
(cloud), find the device through the link, and save it with
`link.devices.add`; from then on the user opens it from the record:

```js
if (oih.context.match === 'setup') {
  // show the form: address, or account and sign-in
} else if (link.device) {
  const record = await link.devices.get(link.device);
  // reach record.hints …
}
```

**The cloud route.** When `link.via === 'cloud'` (a `setup` launch on the
cloud route, or a record added there) `tcp` reaches the internet, not a local
network, and records you add get `via: 'cloud'`. Talk to the vendor's API
with `tls: 'verify'`; addresses of the phone itself are refused with
`forbidden`, and `datagram` and `mdns` fail with `unsupported`. A mini
program that only works this way declares
`requires.host: ["link-cloud", "link-tls"]` and its services in
`permissions.internet`. Keep the account's credentials in
`link.config.set('account', …)` and the vendor's device id in the record's
`hints`.

**Vendor login.** For an OAuth 2.0 login, register a client with the vendor
(the user brings their own client id and secret; never ship one) with the
redirect address `http://127.0.0.1:<port>/<path>`, and use PKCE:

```js
const login = await link.authorize({
  url: 'https://auth.example.com/authorize?response_type=code&client_id=…&redirect_uri=…&state=…&code_challenge=…',
  redirect: 'http://127.0.0.1:47823/callback',
});
// Always show a field for the address the browser ended on as well.
const back = await login.wait();          // null: expired, cancelled, or the app could not listen
const code = back && /[?&]code=([^&]+)/.exec(back);
// … or, when the user pasted the address: login.cancel(), then take code from it
```

`wait()` resolves with the full address the browser came back to, query
included. On iOS the app is suspended while the browser is in front and may
never see it, and `listening` is `false` when the port is taken, so the paste
field is not optional. A new `authorize` ends the previous one.

**Declare, or check at run time.** A feature in `requires.host` keeps an
older app from opening the mini program at all (it asks the user to update).
When the mini program can do without it, leave it out and check instead:

```js
const transport = link.supports('tls') ? 'tls' : 'tcp';     // 8883, or plain 1883 on an older app
if (link.supports('multicast')) { /* listen */ } else { /* poll */ }
```

`supports` says the app knows the request; the gateway may still lack the
hardware (`info().capabilities`, or a `501` / `unsupported`).

**TLS.** The containers have no TLS for raw sockets, so the app does it
(`requires.host: ["link-tls"]`, or `link.supports('tls')`):

```js
const socket = link.tcp('192.168.1.30', 8009, { tls: 'insecure' });   // a Cast device
socket.onConnect(({ tls }) => {
  // tls.peerCertificate: ArrayBuffer (DER) to pin, always there; tls.alpn: the protocol chosen, or null
});
socket.onError(({ code }) => {
  // 'tls_certificate': the chain or the name did not verify ('verify' only)
  // 'tls_handshake': any other handshake failure, or no answer within 15 s
  // 'unsupported': an app without TLS; nothing was sent
});
link.tcp('example.com', 443, {
  tls: { mode: 'verify', serverName: 'example.com', alpn: ['http/1.1'], cert: certPem, key: keyPem },
});
```

`libs/net` (1.1.0) takes the same `tls` for `webSocket(link, { host, port,
tls })` and `connect(link, host, port, { tls })`: a `wss://` WebSocket to a
host of the gateway's network, the `Host` header carrying the name TLS
checks. It needs the link route and fails with `unsupported` before sending
anything when the app lacks `supports('tls')`.

`tls` is `true` (same as `'verify'`), `'verify'`, `'insecure'`, or an object:
`mode`, `serverName` (SNI and the name checked; default the host, none for an
IP address), `alpn`, and `cert` with `key` for a client certificate (PEM text;
both together, at most about 6 KiB).

**Multicast.** Devices that announce their state to a group (Shelly's first
generation with CoIoT on `224.0.1.187:5683`, Xiaomi gateways on
`224.0.0.50:9898`) need not be polled:

```js
const { capabilities } = await link.info();
if (capabilities.some((c) => c.id === 'multicast')) {
  const coiot = await link.datagram({ listen: '224.0.1.187:5683' });
  coiot.onMessage(({ host, port, data }) => {
    // through a gateway host is '0.0.0.0' and port 0: find the device in the payload
  });
}
```

The gateway (or the phone on its own network) joins the group for as long
as the channel is open; `send()` throws `bad_request`. It fails with
`unsupported` when the gateway has no `multicast`, on an iPhone on its own
network (iOS does not let the app receive multicast), and in an app older
than this; with `gateway` when the group cannot be joined (the reason is in
the message). Through the server, datagrams that arrive together may come
as one message, back to back; a protocol whose payload has no length (CoAP)
then loses those.

**Bluetooth LE.** The gateway lends its controller; it does not know any
device, does not pair and keeps nothing. Advertisements come as they were
received, values are `ArrayBuffer`s, and handles are those `services()`
gave on this connection.

```js
const ble = await link.ble();                       // 'gateway' when the gateway's Bluetooth is off
ble.onAdvertisement(({ address, addressType, rssi, data, scanResponse, connectable }) => {
  // data: the AD structures; parse without relying on their order
});
await ble.scan({ active: true });
await ble.stopScan();

const { conn, mtu } = await ble.connect('A4:C1:38:00:11:22', { timeout: 10000 });
const services = await ble.services(conn);          // [{ uuid, start, end, characteristics: [{ uuid, handle, properties, descriptors }] }]
const value = await ble.read(conn, 3);              // ArrayBuffer
await ble.write(conn, 7, new Uint8Array([1]), { response: false });
ble.onNotify(({ conn, handle, value }) => {});
await ble.subscribe(conn, 3);                       // the gateway writes the CCCD
ble.onDisconnected(({ conn, reason }) => {});       // the device went away (not after your disconnect)
await ble.disconnect(conn);
ble.close();                                        // its scan, subscriptions and connections end with it
```

A command fails with a `code` of `bad_request`, `busy` (no connection left,
or the address is already connected), `not_connected`, `timeout`, `gatt`
(the device answered an ATT error, in `error.att`) or `failed`.
`request(op, fields)` sends any command of the protocol and resolves with
the whole reply (values in hex). UUIDs are lower-case 128-bit; the
capability `ble` of `info()` has `connections`, `active` and `raw`.

**Serial ports.** For coordinators and adapters plugged into the gateway:

```js
const ports = await link.serial.list();             // [{ name, description, manufacturer, serialNumber, vid, pid }]
const zigbee = ports.find((p) => p.vid === '10C4' && p.pid === 'EA60');
const port = await link.serial.open(zigbee.name, { baudRate: 115200, rtscts: true });
port.onMessage(({ message }) => { /* ArrayBuffer */ });
port.write(frame);
port.onClose(() => {});
port.close();
```

`list()` fails with `unsupported` when the gateway cannot list its ports;
ask the user for the name then. `open()` takes `baudRate` (115200),
`dataBits` (8), `stopBits` (1), `parity` (`'none'`, `'odd'`, `'even'`),
`rtscts`, `interCharacterTimeout` (ms), `minimumReadSize` (1) and `rs485`
`{ enable, rtsHighDuringSend, rtsHighAfterSend, rxDuringTx,
delayRtsBeforeSend, delayRtsAfterSend }`; it fails with `gateway` when the
port cannot be opened. On the phone's own network there are no serial
ports (`unsupported`).

Besides the codes above, link calls fail with `forbidden` (channel not
declared), `unauthorized`, `not_found`, `too_large` (a value over 32 KiB, a
device name over 64 characters, hints over 4 KiB), `quota` (the mini
program's 256 KiB of values, or of device records, are used up) and
`gateway` (the gateway or the server failed).
`data` is a string (sent as UTF-8), an `ArrayBuffer`, a typed array or an
array of bytes.

## What a mini program may reach

The container does not restrict addresses. Talk to your device and to the
origins you declare in `permissions.internet`, nothing else — reviewers check
this ([STANDARD.md](STANDARD.md#6-security-model)). With `permissions.network`
you may also talk to the other hosts your protocol needs on the device's
network.
