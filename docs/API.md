# The SDK: `window.oih` (apiLevel 1)

A mini program talks to the app through the SDK. Load it from the host, before
your own scripts:

```html
<script src="_oih/sdk.js"></script>
```

(From a page in a subdirectory of the package the address is
`../_oih/sdk.js`.) The file is served by the host with the launch context
filled in, so `oih` is complete as soon as the script has run; there is nothing
to wait for. Do not copy `sdk.js` into your package.

Types for editors and TypeScript are in [`sdk/oih.d.ts`](../sdk/oih.d.ts).
What the host does behind each call is defined in
[STANDARD.md](STANDARD.md#4-the-session).

## The launch context

```js
oih.apiLevel            // 1
oih.context             // everything the host handed over, see STANDARD.md 4.1
oih.endpoint            // shorthand for oih.context.endpoint
oih.locale              // language of the app, e.g. "zh-CN"
```

```js
const { name, host, port, protocol, origin, model, mdnsType, txt } = oih.endpoint;
oih.context.match        // "mdnsType" | "txt" | "manual": how you were chosen
oih.context.permissions  // { ports: false, internet: [] }
```

`host` and `port` are where the app connects. You normally do not use them
yourself: `oih.device` reaches the device for you, also when it is behind a
gateway on the other side of the world.

## `oih.device`: the device you were opened for

### HTTP

```js
const status = await oih.device.json('/api/status');

await oih.device.json('/api/switch', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ on: true }),
});

const response = await oih.device.fetch('/snapshot.jpg');   // a normal Response
image.src = oih.device.url('/stream.mjpeg');                // an address for <img>, <video>, <iframe>
```

- `oih.device.url(path, options?)` returns a same-origin address that leads to
  `path` on the device.
- `oih.device.fetch(path, init?, options?)` is `fetch()` against the device.
- `oih.device.json(path, init?, options?)` also parses the JSON body and
  rejects with an error whose `code` is `http_<status>` when the status is not
  2xx.

`options` is `{ https?: boolean, port?: number }`. `https: true` talks TLS to
the device (its certificate is not verified).

The requests come from the app, not from a browser: the device sees no
`Origin` and no CORS is involved. Cookies the device sets work and stay inside
your session.

### WebSocket

```js
const socket = oih.device.webSocket('/events');            // a normal WebSocket
const secure = oih.device.webSocket('/events', ['v1'], { tls: true });
```

### Raw TCP

```js
const tcp = oih.device.tcp();                 // the port you were opened for
tcp.onopen = () => tcp.send('status\n');      // strings are sent as UTF-8, or send an ArrayBuffer
tcp.onmessage = (message) => {
  const bytes = new Uint8Array(message.data); // always an ArrayBuffer
};
tcp.onclose = (event) => {
  // 1000: the device closed the connection
  // 4500: the device could not be connected; 4501: connection error
  console.log(event.code, event.reason);
};
```

The result is a WebSocket that stands for one TCP connection. TCP is a stream:
one `send` is not one message for the device, and what arrives may be split or
joined differently.

### UDP

```js
const udp = oih.device.udp();
udp.onopen = () => udp.send(new Uint8Array([0x01, 0x02]));
udp.onmessage = (message) => { /* one datagram from the device */ };
```

One message is one datagram. Only what the device's address and port send
comes back.

### Other ports of the same device

Declare it in the manifest:

```json
"permissions": { "ports": true }
```

and pass `port` to any of the calls above:

```js
const main = oih.endpoint.remotePort ?? oih.endpoint.port;  // the device's own port number
const tcp = oih.device.tcp({ port: main + 1 });
const page = oih.device.url('/', { port: 8080 });
await oih.device.reach(8080);   // optional: sets the port up now and reports failure early
```

`port` is always the port number on the device. (For a device behind a
gateway, `oih.endpoint.port` is a port of the app; `remotePort` is the
device's.) Without the permission these calls fail with `permission_denied`.

### Renaming

```js
const name = await oih.device.rename('Desk lamp');   // stored by the app, shown in its lists
```

## `oih.ui`: the page of the app around you

```js
await oih.ui.setTitle('Desk lamp');
await oih.ui.toast('Saved');
await oih.ui.toast('The device does not answer', { error: true });
await oih.ui.copy(text);
await oih.ui.showDeviceInfo();           // the app's page with the details of the device
const opened = await oih.ui.openExternal('https://example.com/manual');  // asks the user first
await oih.ui.close();                    // closes the mini program
```

The app already draws a title bar with the name of the device, a reload button
and a button for the device details. Do not draw your own.

## `oih.storage`: remembering things

```js
await oih.storage.set('unit', 'celsius');        // for the whole mini program
const unit = await oih.storage.get('unit');      // null when absent
await oih.storage.remove('unit');
const keys = await oih.storage.keys();
await oih.storage.clear();

await oih.storage.device.set('lastScene', 3);    // the same API, separate for every device
```

Values are anything JSON can hold; at most 1 MiB per mini program, removed
when the mini program is uninstalled. `localStorage`, cookies and IndexedDB of
the page do **not** survive: every launch has a new origin.

## Language and appearance

```js
const title = oih.localize({ en: 'Brightness', zh: '亮度', 'zh-TW': '亮度' });
```

`oih.localize` picks the text for the language of the app: the exact tag, the
same language, English, anything.

The SDK sets the colours of the app as CSS variables on the root element and
`data-oih-theme="light|dark"`:

```css
body   { background: var(--oih-background); color: var(--oih-on-surface); }
.card  { background: var(--oih-surface); }
button { background: var(--oih-primary); color: var(--oih-on-primary); }
.muted { color: var(--oih-on-surface-variant); }
```

`--oih-primary`, `--oih-on-primary`, `--oih-primary-container`,
`--oih-on-primary-container`, `--oih-secondary-container`,
`--oih-on-secondary-container`, `--oih-background`, `--oih-surface`,
`--oih-surface-variant`, `--oih-on-surface`, `--oih-on-surface-variant`,
`--oih-outline`, `--oih-error`, `--oih-on-error`.

## Errors

Calls to the host reject with an `Error` whose `name` is `OihError` and whose
`code` is one of:

| Code | Meaning |
| --- | --- |
| `bad_request` | An argument is missing or wrong. |
| `permission_denied` | The manifest does not declare the permission this needs. |
| `unreachable` | The device (or the port) cannot be reached. |
| `unsupported` | Not possible for this endpoint, e.g. another UDP port of a device behind a gateway. |
| `quota_exceeded` | The storage is full. |
| `unknown_method` | The host does not know this method (it implements an older revision). |
| `failed` | The host failed, or is gone because the page outlived the session. |
| `http_<status>` | Only from `oih.device.json`: the device answered with this status. |

`oih.call(method, args)` calls a host method by name; use it to try a method
that a later revision of the standard added and catch `unknown_method`.

## What the page may load

Everything in your package, the device you were opened for, and the origins in
`permissions.internet`:

```json
"permissions": { "internet": ["https://api.example.com", "wss://*.example.com"] }
```

Scripts, styles and fonts always come from the package: bundle your libraries,
a `<script src="https://cdn…">` will not load. The exact policy is in
[STANDARD.md](STANDARD.md#6-security-model).
