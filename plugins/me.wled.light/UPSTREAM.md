# Upstream

This mini program is written after the Home Assistant integration `wled` (WLED).
No code of Home Assistant is copied: the protocol is rewritten in JavaScript after the
integration and the libraries it pins below. Update this file when you follow a newer
Home Assistant or library version.

| | |
| --- | --- |
| Home Assistant | [home-assistant/core](https://github.com/home-assistant/core) at `64337aea90fb2c2bf541bc2854882e7b0017b3fe` |
| Integration | [`homeassistant/components/wled`](https://github.com/home-assistant/core/tree/64337aea90fb2c2bf541bc2854882e7b0017b3fe/homeassistant/components/wled) |
| Documentation | <https://www.home-assistant.io/integrations/wled> |
| Code owners | @frenck, @mik-laj |
| Integration type | device |
| IoT class | local_push |
| Quality scale | platinum |
| Categories | lighting.led_strips_controllers, diy_makers.boards_hardware |
| Connectivity | network |
| Lane, family | mdns_tcp, wled (ha-device-classes.json) |

## Libraries

| Library | Version | |
| --- | --- | --- |
| `wled` | `1.1.1` | [PyPI](https://pypi.org/project/wled/1.1.1/) |

## Discovery

`npm run new -- --from-ha` took these rules into `oih.plugin.json` from the manifest:

- `match.zeroconf`: 1 rule

`permissions.network` is `tcp` (HTTP and the WebSocket to the device's address
in the gateway's network) and `mdns` (finding a saved device again by its MAC).

## What follows what

`utils/wled.js` is the protocol, `pages/index/` only shows the store of
`libs/entities` and saves the device record.

| Here | Home Assistant / `wled` 1.1.1 |
| --- | --- |
| `update()`: `GET /json` until the complete lists came once, then `/json/si`; `/json/eff`, `/json/pal` when the counts, the light capabilities or the boot time change; `/presets.json` when `info.fs.pmt` or the boot time changes | `WLED.update()`, `_check_catalog_changed`, `_check_presets_changed` |
| `POST /json/state` with `"v": true`, the answer applied as the new state; three tries on a connection error or a 503 | `WLED.request()` with `backoff` |
| WebSocket `/ws` when `info.ws` ≥ 0; polling every 10 s without it, an immediate update when an open socket drops, a busy answer asked once more with `{"v": true}` | `coordinator._use_websocket`, `WLED.listen()`, `SCAN_INTERVAL` |
| Firmware before 0.14.0 refused; a device with another MAC refused | `MIN_REQUIRED_VERSION`, `mac_address_mismatch` |
| `light.wled_<mac>` (main, only with more than one segment), `light.wled_<mac>_<segment>`: colour modes from the light capabilities, colour temperature 2000–6535 K over `cct` 0–255, transition in 100 ms units, one segment also switches and dims the whole device | `light.py`, `const.py` |
| `GET /json/cfg` with the lists and every 5 minutes, only `hw.led` kept; a segment whose outputs all have RGB, white and warm/cold white, without `cr`, offers `color_temp` and `rgbww`, the white split and combined over warm and cold white as WLED does | `_has_warm_and_cold_white`, `Device.segment_led_outputs`, `split_white`, `combine_white` |
| `select`: preset, playlist, live override, colour palette per segment | `select.py` |
| `number`: speed and intensity per segment | `number.py` |
| `switch`: nightlight, sync send, sync receive (`rgrp` since 0.15), AudioReactive, reverse and freeze per segment | `switch.py`, `WLED.sync()` |
| `button`: restart (`GET /reset`), next playlist entry (`np`, since 0.15) | `button.py` |
| `sensor`: estimated current, LED count, max current, IP, usermod temperature and humidity | `sensor.py` |

Entity ids are `<domain>.wled_` followed by Home Assistant's unique id.

## Not taken over, or different

- **Effects** are the `effect_list` and `effect` of each segment light, as in
  Home Assistant; there is no separate effect select.
- **Live override** options are `off`, `on`, `until_restart` (Home Assistant:
  `0`, `1`, `2` with these labels), so the entity list can show words.
- **Firmware update** (`update.py`) is not offered.
- **Sensors disabled by default** in Home Assistant (uptime, free memory, Wi-Fi
  signal, RSSI, channel, BSSID, internal temperature) are left out.
- **`keep_master_light`**: the main light is there only with more than one
  segment.
- A segment light whose capabilities are unknown offers `onoff`, as Home
  Assistant does with no colour modes.
- `xy_color` is refused; the light component sends `hs_color`, turned into RGB
  (and into RGBW or RGBWW the way Home Assistant does for such lights).
