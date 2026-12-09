Written after Home Assistant's `hue` integration and Hue's CLIP v2. Pairing
uses the v1 `POST /api` button flow. Lights, rooms (grouped lights), scenes,
temperature, motion and light level are read once, then followed on
`/eventstream/clip/v2`. If that stream cannot be opened, the same data is
polled every 5 seconds. A scene button recalls it. No upstream code is copied.
