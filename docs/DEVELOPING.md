# Writing a mini program

You need Node.js 22 or later, a browser, and — for the last step — the
OpenIoTHub app.

```bash
git clone https://github.com/OpenIoTHub/miniprogram-plugins
cd miniprogram-plugins
npm install
```

## 1. Start from the template

```bash
npm run new -- io.github.yourname.devices.lamp --author "Your Name" --name "My lamp"
```

The id is a reverse-domain name under a domain you control
(`io.github.<your GitHub name>.…` works for everyone). It names the directory
`plugins/<id>/`, and it is the `model` your device should advertise.

A mini program is a directory:

```
plugins/io.github.yourname.devices.lamp/
  manifest.json     who you are and which devices you open
  index.html        the page the app opens; loads _oih/sdk.js
  app.js, style.css, icon.png, …
```

There is no build step. If you use a framework, build it into this directory;
only what a browser needs belongs here.

## 2. Say which devices you open

In `manifest.json`, `match` has the three ways a plugin is used
([STANDARD.md](STANDARD.md#2-the-three-ways-a-plugin-is-used)):

```jsonc
{
  "match": {
    // 1. Devices that already advertise an mDNS type of their own.
    "mdnsTypes": ["_example-lamp._tcp"],
    // 2. Devices that say what they are in their TXT record. You always have
    //    {"model": "<your id>"}; add rules for other models you handle.
    "txt": [{ "model": "com.example.lamp-*", "hw": "v2" }],
    // 3. Listed under "Open with" for port mappings the user added by hand,
    //    suggested first on these ports.
    "openWith": { "ports": [8266] }
  }
}
```

For a new device the simplest is: advertise `_iotdevice._tcp` with
`model=<your id>` in the TXT record and declare nothing in `match`.

The schema is referenced from the template's manifest (`"$schema"`), so an
editor completes and checks it as you type.

## 3. Run it in a browser

```bash
npm run dev -- plugins/io.github.yourname.devices.lamp --device 192.168.1.20:80
```

and open the address it prints. The development host stands in for the app: it
serves your files the way the app does, hands you the same launch context,
applies the same content security policy and permissions, and forwards
`oih.device.*` to the device you named. The page shows your mini program in a
frame like the app's, the launch context, and every host method you call. Edit
a file and press reload.

Options that change what your mini program is told:

```bash
--model com.example.lamp --txt hw=v2 --txt mac=aabbcc   # the TXT record
--mdns-type _example-lamp._tcp                          # the mDNS type
--match manual                                          # as if chosen under "Open with"
--protocol udp                                          # a UDP port mapping
--locale zh-CN --dark
```

No device at hand? The repository has a simulated one:

```bash
npm run dev -- examples/com.example.demo-switch --demo
```

`--demo` starts it and opens your mini program for it. It has an HTTP API, a
WebSocket that pushes its state, a TCP console and a UDP responder
(`tools/lib/demo-device.mjs` lists them). To put it on your network, where the
app on a phone finds it by itself:

```bash
npm run demo-device -- --advertise                          # _iotdevice._tcp, model=com.example.demo-switch
npm run demo-device -- --advertise --type _oih-demo._tcp    # a type of its own, no model
```

What the development host cannot show you: the web view of each platform. It
runs your page in your desktop browser. Test in the app before you submit.

## 4. Look at the examples

| | Shows |
| --- | --- |
| [`examples/com.example.template`](../examples/com.example.template) | The smallest useful mini program: the endpoint, one request, storage. `npm run new` copies it. |
| [`examples/com.example.demo-switch`](../examples/com.example.demo-switch) | Matched by TXT record (`model`) or by an mDNS type. HTTP, WebSocket push, a TCP console on another port (`permissions.ports`), renaming the device. |
| [`plugins/cloud.iothub.tools.endpoint-inspector`](../plugins/cloud.iothub.tools.endpoint-inspector) | Opened by the user on any port mapping, TCP or UDP. HTTP requests, raw TCP and UDP, the launch context. This one is published in the catalog. |

The SDK is described in [API.md](API.md).

## 5. Check it

```bash
npm run validate -- plugins/io.github.yourname.devices.lamp
```

checks the manifest against the standard and the package against the
submission rules, and tells you what to change. The same check runs on your
pull request.

## 6. Try it in the app

```bash
npm run pack -- plugins/io.github.yourname.devices.lamp
```

writes `<id>-<version>.zip`. In the app: **Profile → Mini programs → Install
from file**. A mini program installed this way can be inspected with the
developer tools of a desktop browser (Safari for iOS and macOS,
`chrome://inspect` for Android), and its `console` output appears in the log
of a debug build of the app.

To test the whole path including the catalog, build one and point the app at
it:

```bash
npm run build        # writes dist/: index.json, packages/, icons/
npm run serve        # serves dist/ on port 8000 and prints the address
```

In the app: **Profile → Mini programs → Catalog address**, enter the address
it printed (`http://<your computer>:8000/`). Leave the field empty to go back
to the published catalog. Any static file server works as well.

## 7. Submit it

Open a pull request that adds `plugins/<id>/`. See
[CONTRIBUTING.md](../CONTRIBUTING.md) for the rules and the review.

To update a mini program, change its files **and raise `version`**; a
published version never changes.
