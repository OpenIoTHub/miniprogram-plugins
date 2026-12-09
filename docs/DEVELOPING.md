# Writing a mini program

A mini program is a standard mini program project (WXML, WXSS, JavaScript,
JSON) that runs in [Dimina](https://github.com/didi/dimina), the engine of the
OpenIoTHub app on Android, iOS, macOS, Windows and Linux.

You need Node.js 22.22.3 or later (the Dimina compiler requires it) and, to
see your mini program run on your computer, the Dimina Desktop runtime
(below). For the last step you need the OpenIoTHub app.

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
`plugins/<id>/`, it is the `model` your device should advertise, and with `_`
for `.` it is the Dimina appId (`io_github_yourname_devices_lamp`).

A mini program is a directory:

```
plugins/io.github.yourname.devices.lamp/
  oih.plugin.json       who you are and which devices you open
  project.config.json   "appid": the appId
  app.json              pages, window; the first page is the entry page
  app.js                App({ onLaunch(options) { oih.init(options) } })
  app.wxss
  pages/index/index.{js,json,wxml,wxss}
  utils/oih.js          the helper, copied unchanged from sdk/oih.js
  icon.png              the icon in the catalog (oih.plugin.json "icon")
```

The Dimina compiler (`dmcc`) builds the directory; you never ship what it
writes. Write the pages as for any mini program: `Page`, `Component`, `wx.*`,
`setData`, WXML templates. The Dimina documentation lists which `wx` APIs and
components it has.

## 2. Say which devices you open

In `oih.plugin.json`, `match` has the three ways a plugin is used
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

The schema is referenced from the template's declaration (`"$schema"`), so an
editor completes and checks it as you type.

## 3. Run it on your computer

Get the Dimina Desktop runtime 1.9.2 for your system from the
[Dimina releases](https://github.com/didi/dimina/releases/tag/v1.9.2)
(`dimina-desktop-sdk-1.9.2-<os>-<arch>`), unpack it, and tell the tools where
its executable is:

```bash
export DIMINA_RUNTIME="$HOME/dimina/runtime/darwin-arm64/Dimina Desktop.app/Contents/MacOS/Dimina Desktop"
```

Then:

```bash
npm run dev -- plugins/io.github.yourname.devices.lamp --device 192.168.1.20:80
```

compiles your mini program, opens it in a Dimina window with the launch
context the app would give it for that device, and compiles again whenever you
save a file; reopen the window (`r` and Enter in the terminal) to see the
change. Without a runtime (`--no-runtime`) it only compiles and prints the
launch path, which you can paste into any Dimina host.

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

A mini program that adds devices by address or through a cloud account
(`setup` in its declaration) is opened without a device, as from *Other
device* in the app; the device records it saves land in `.dev/link/`:

```bash
npm run dev -- plugins/io.github.yourname.devices.lamp --setup local   # the address is asked for
npm run dev -- plugins/io.github.yourname.cloud --setup cloud          # the cloud route: TCP to the internet only
npm run dev -- plugins/io.github.yourname.cloud --cloud --link-device <id>   # open a cloud record
```

`link.authorize()` opens this computer's browser (and prints the address).

What the desktop runtime does not have: the extension module of the app
(`oih.device.rename`, `oih.ui.showDeviceInfo`, `oih.ui.openExternal` reject
with `unsupported`), and the native parts of the mobile containers. Test in
the app before you submit.

## 4. Look at the examples

| | Shows |
| --- | --- |
| [`examples/com.example.template`](../examples/com.example.template) | The smallest useful mini program: the endpoint, one request, storage. `npm run new` copies it. |
| [`examples/com.example.demo-switch`](../examples/com.example.demo-switch) | Matched by TXT record (`model`) or by an mDNS type. HTTP, WebSocket push, a TCP console on another port (`permissions.ports`), renaming the device. |
| [`plugins/cloud.iothub.tools.endpoint-inspector`](../plugins/cloud.iothub.tools.endpoint-inspector) | Opened by the user on any port mapping, TCP or UDP. HTTP requests, raw TCP and UDP, the launch context. This one is published in the catalog. |

The helper is described in [API.md](API.md).

## 5. Check it

```bash
npm run validate -- plugins/io.github.yourname.devices.lamp
```

checks the declaration against the standard, compiles the project, and checks
the package against the submission rules, and tells you what to change. The
same check runs on your pull request.

## 6. Try it in the app

```bash
npm run pack -- plugins/io.github.yourname.devices.lamp
```

writes `<id>-<version>.zip`, the package the app installs. In the app:
**Profile → Mini programs → Install from file**. Its `console` output appears
in the log of a debug build of the app.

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
