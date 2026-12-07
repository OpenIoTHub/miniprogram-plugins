# Submitting a mini program

Thank you for writing a plugin. This page is the checklist for a submission
and what the reviewers look at. How to write one is in
[docs/DEVELOPING.md](docs/DEVELOPING.md); the rules behind this page are in
[docs/STANDARD.md](docs/STANDARD.md).

## Before you open a pull request

1. Your mini program is one directory, `plugins/<id>/`, and the pull request
   touches nothing else. (Changes to the standard, the SDK or the tools go
   into a pull request of their own.)
2. `npm run validate -- plugins/<id>` passes. It checks, among other things:
   - `oih.plugin.json` conforms to the standard, with no members the standard
     does not define;
   - the directory is named after the `id`, and `appid` in
     `project.config.json` is the `id` with `.` replaced by `_`;
   - `app.json` lists the pages, and the first page exists;
   - every `utils/oih.js` (or wherever you keep it) is an unchanged copy of
     `sdk/oih.js`;
   - the mini program compiles with the Dimina compiler;
   - `description`, `license` and `icon` are there; the icon is a square PNG of
     96 to 512 pixels and at most 100 KiB;
   - the package has at most 500 files and 8 MiB, and only file names the
     standard allows;
   - no model or mDNS type that you claim belongs to a plugin built into the
     app ([`reserved.json`](reserved.json)) or to another mini program.
3. You tried it in Dimina Desktop (`npm run dev`) and in the app
   (`npm run pack`, then *Install from file*), on at least one platform,
   against the real device or service. Say which in the pull request.
4. For an update: `version` is higher than the published one. A published
   version never changes.

## Rules

**Identity**

- The `id` is a reverse-domain name under a domain you control.
  `io.github.<your GitHub name>.…` is fine. The prefix `cloud.iothub.` is for
  the maintainers of OpenIoTHub.
- You only claim devices that are yours to claim: your own models and mDNS
  types, or widely used open ones (then say in the pull request why your mini
  program should be the one that opens them). The first accepted claim owns a
  model or type.
- `name` and `description` say what the mini program does and for which
  devices, in English at least; more languages are welcome.

**Content**

- Everything the mini program needs is in the package: no scripts, styles or
  fonts from the internet. Commit the source (WXML, WXSS, JavaScript); if
  parts of it are minified or generated, link their source in `homepage`.
- Ask only for the permissions you use. The Dimina container does not enforce
  them: a mini program can reach any address, so the review does. Talk only
  to the device you were opened for (and its `permissions.ports`) and to the
  origins of `permissions.internet`. `permissions.internet` needs a reason
  in the pull request: which service, what is sent to it, and why the mini
  program cannot work without it. Mini programs that only talk to the device
  are reviewed much faster.
- No advertising, no analytics or tracking, no cryptocurrency mining, no
  collection of what the user or the device sends beyond what the mini program
  needs to do its job. Credentials the user types stay on the device or in
  `oih.storage`.
- The mini program does what its description says and nothing else. It does
  not try to reach beyond what the app grants it.
- You have the right to publish it under the `license` you state, including
  everything bundled in it.

**Quality**

- It works in a narrow window (a phone) and follows the colours the app hands
  over (light and dark).
- It copes with a device that does not answer: a message, not a blank page.
- Texts the user sees go through `oih.localize` when you provide more than one
  language.
- It works where the extension module is missing (the desktop runtime):
  `oih.device.rename` and `oih.ui.showDeviceInfo` fail with `unsupported`
  there.

## Review

A maintainer reads `oih.plugin.json` and the code, and tries the mini program when
a device or a simulator for it is available. Expect questions about
permissions and about anything that is hard to read; unreadable (obfuscated)
code is not accepted. We may ask for changes, and we may decline a mini
program that does not fit these rules.

After the merge, the publish workflow builds the catalog and the mini program
appears in the app within a few hours (the app and the mirrors cache the
index).

## Changing or removing a mini program

- The author of a mini program — whoever submitted it, or whoever the
  `author` in its `oih.plugin.json` names — may update it or ask for its removal at any
  time.
- The maintainers remove a mini program that breaks these rules, that is
  reported to misbehave, or whose device makers ask for it with good reason.
  Removal takes it out of the catalog; the app then offers no installation
  and no update, and copies that are already installed keep working until the
  user removes them.
- Security problems: please do not open a public issue. Write to the
  maintainers through the security advisories of the repository.

## Changing the standard

Open an issue first. Changes to `schema/`, `sdk/`, `reserved.json` or the
conformance cases must keep [the rules for versions](docs/STANDARD.md#7-versions),
come with conformance cases, and need the matching change in the app (which
keeps copies of these files and tests that they are equal).
