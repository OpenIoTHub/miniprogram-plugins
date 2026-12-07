# OpenIoTHub mini program plugins

[简体中文](README.zh-CN.md)

Mini programs are plugins for the [OpenIoTHub](https://github.com/OpenIoTHub)
app that anyone can write to control one device or service. A mini program
is a standard WeChat-style mini program (`app.json`, pages of WXML, WXSS and
JavaScript) plus an `oih.plugin.json` that says what it opens. It is compiled
with the [Dimina](https://github.com/didi/dimina) compiler, and the app runs
it in the Dimina container: natively on Android and iOS, in the Dimina
Desktop runtime on macOS, Windows and Linux. The app hands the mini program
the device it was opened for — its address, its port, its TXT record — and the
mini program talks to it with the standard `wx` API over HTTP, WebSocket, TCP
or UDP, also when the device is in a remote network behind an OpenIoTHub
gateway.

A mini program may also expose the same device to the app's AI. The optional
`mcp` member of `oih.plugin.json` (standard section 3.4) names the tools, and
`mcp/server.js` implements them. The app runs that service for a matched
device without opening the page.

This repository is

- **the plugin standard**: [docs/STANDARD.md](docs/STANDARD.md), the JSON
  Schemas in [`schema/`](schema) and the conformance cases in
  [`tests/fixtures/`](tests/fixtures);
- **the helper library** that mini programs copy into their package:
  [`sdk/oih.js`](sdk/oih.js) with its types [`sdk/oih.d.ts`](sdk/oih.d.ts),
  described in [docs/API.md](docs/API.md);
- **the tools** to write, compile, check and package a mini program, in
  [`tools/`](tools);
- **the mini programs themselves**: every directory in [`plugins/`](plugins)
  was submitted by pull request, reviewed, and is published in the catalog the
  app reads.

## How a plugin gets to open a device

The app has native plugins (written in Dart, shipped with the app) and mini
program plugins (this repository). Both are matched to devices in the same
three ways:

1. **mDNS type** — the service type maps straight to a plugin; for devices
   that already advertise a type of their own.
2. **TXT record** — the app's own convention: devices advertise
   `_iotdevice._tcp` and say what they are in the TXT record;
   `model=<plugin id>` opens that plugin.
3. **Chosen by the user** — a port mapping added by hand is opened with the
   plugin the user picks under *Open with*.

TXT comes before the mDNS type, native plugins come before mini programs, and
every model and mDNS type has exactly one owner. The details are in
[the standard](docs/STANDARD.md#2-the-three-ways-a-plugin-is-used).

## Write one

You need Node.js 22.22.3 or later (the Dimina compiler requires it) and, to
see the mini program run, the Dimina Desktop runtime 1.9.2
([DEVELOPING.md](docs/DEVELOPING.md#3-run-it-on-your-computer) says where to
get it).

```bash
npm install
npm run new -- io.github.yourname.devices.lamp --author "Your Name"
export DIMINA_RUNTIME="/path/to/Dimina Desktop"
npm run dev -- plugins/io.github.yourname.devices.lamp --device 192.168.1.20:80
```

[docs/DEVELOPING.md](docs/DEVELOPING.md) walks through it; no device is needed
to start (`--demo` brings a simulated one). When it works, open a pull request
— [CONTRIBUTING.md](CONTRIBUTING.md) says what is expected.

| Command | |
| --- | --- |
| `npm run new -- <id> --author <name>` | Start a mini program from the template. |
| `npm run dev -- <directory> --device <host:port>` | Compile it, run it in Dimina Desktop against a device with the launch context the app would give, and rebuild on every change. |
| `npm run demo-device` | A simulated device to develop against. |
| `npm run validate [-- <directory>…]` | Check mini programs against the standard and the submission rules, and compile them. |
| `npm run pack -- <directory>` | Make the Dimina package (zip) that the app installs from a file. |
| `npm run build` | Build the catalog (`dist/`: `index.json`, packages, icons). |
| `npm run serve` | Serve a built catalog on this computer, to point the app at it. |
| `npm test` | The tests of the tools, the helper library and the examples' device. |

## The catalog and the app

`npm run build` turns `plugins/` into the catalog: `index.json`
(`indexVersion` 2) with every declaration, and one Dimina package (zip) and
one icon per mini program. The
[publish workflow](.github/workflows/publish.yml) builds it on every push to
`main` and commits it to the `dist` branch; published packages are never
changed, only added.

The app reads `index.json` from a list of addresses of that branch (jsDelivr
mirrors first, GitHub last):

```
https://cdn.jsdelivr.net/gh/OpenIoTHub/miniprogram-plugins@dist/
https://fastly.jsdelivr.net/gh/OpenIoTHub/miniprogram-plugins@dist/
https://raw.githubusercontent.com/OpenIoTHub/miniprogram-plugins/dist/
```

The address can be changed: when building the app
(`--dart-define=OIH_MINIPROGRAM_CATALOG=<address>[,<address>…]`), and in the
app under *Profile → Mini programs → Catalog address*. Any static file server
that serves the output of `npm run build` is a catalog.

## Where this repository lives

This is `github.com/OpenIoTHub/miniprogram-plugins`. Pull requests with new
mini programs go here (see [CONTRIBUTING.md](CONTRIBUTING.md)); every push to
`main` rebuilds the catalog on the `dist` branch, which is what the app reads.

The OIH workspace of the app checks this repository out as the submodule
`client/miniprogram-plugins`, next to the app (`client/openiothub_app`).
Nothing in here depends on that workspace; `tests/sync.test.mjs`, which keeps
the app's copies of the standard equal to this repository, skips itself when
the app is not next to it.

## License

The standard, the SDK, the tools and the examples are under the
[MIT license](LICENSE). Every mini program in `plugins/` is under the license
its `oih.plugin.json` names.
