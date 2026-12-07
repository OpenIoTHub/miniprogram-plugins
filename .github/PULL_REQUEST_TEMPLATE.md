<!-- Adding or updating a mini program? Keep this template. For changes to the
     standard, the SDK or the tools, delete it and describe your change. -->

## Mini program

- Directory: `plugins/<id>/`
- New, or update from version … to …:
- What it opens (device or service), and how it is matched:
  - [ ] mDNS type: `…`
  - [ ] TXT record: `model=…`
  - [ ] chosen by the user under *Open with*

## Permissions

- [ ] none besides the device it is opened for
- [ ] `permissions.ports` — which ports and why:
- [ ] `permissions.internet` — which origins, what is sent to them, and why:

## Checked

- [ ] `npm run validate -- plugins/<id>` passes (it compiles with the Dimina compiler)
- [ ] tried with `npm run dev -- plugins/<id>` in Dimina Desktop, and in the app
      (platform and app version: … ) against (device / firmware: … )
- [ ] the pull request only touches `plugins/<id>/`
- [ ] for an update: `version` in `oih.plugin.json` was raised
- [ ] `utils/oih.js` is an unchanged copy of `sdk/oih.js`
- [ ] I have the right to publish this under the license named in
      `oih.plugin.json`, and I have read [CONTRIBUTING.md](../blob/main/CONTRIBUTING.md)
