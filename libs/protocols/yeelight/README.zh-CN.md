# libs/protocols/yeelight

[English](README.md)

小程序用的 Yeelight 局域网控制。依赖 `bytes` 与 `net`。对照 Yeelight WiFi Light Inter-Operation Specification、`yeelight` 库 0.7.16 与 Home Assistant 的 `yeelight`（`64337aea`）编写；它们的代码都没有拷贝。灯的*局域网控制*必须打开（Yeelight 应用，灯的设置）。

```js
var net = require('../../utils/libs/net/index.js');
var yeelight = require('../../utils/libs/protocols/yeelight/index.js');

yeelight.open(link).then(function (udp) {             // the link's datagram channel
  return yeelight.search(udp, { timeout: 3000 });     // [{ id, host, port, model, support, name, … }]
}).then(function (lamps) {
  var lamp = lamps[0];
  var driver = yeelight.attach({
    net: net.create(link), store: store,
    host: lamp.host, port: lamp.port, id: lamp.id, model: lamp.model, support: lamp.support, name: lamp.name,
  });
});
```

| 文件 | |
| --- | --- |
| `discovery.js` | `search(transport, { timeout, hosts, onFound })`：向 239.255.255.250:1982 发送 `M-SEARCH`，`ST: wifi_bulb`，共三次；`parseAnswer(bytes, text or hex)` 读取一条回答（或已发现端点的 `ha.payload`）；`searchMessage()` |
| `transport.js` | `open(link, { route })`：一个 UDP 套接字，与 `protocols/miio` 相同 |
| `client.js` | `Client({ net, host, port, timeout })`：`connect()`、`send(method, params)`、`getProps(names)`，事件 `connect`、`props`、`close` |
| `light.js` | `attach({ net, store, host, port, id, model, support, name, deviceId, room, transition, interval, handle, onError, onState })` |

## 实体

- **灯**：开与关、亮度、色温（范围按型号：彩色灯、灯带和床头灯为 1700–6500 K，吸顶灯和白光灯为 2700–6500 K，`mono*` 没有），彩色灯的色相与饱和度（`set_hsv`；RGB 颜色读回为 `rgb_color`），过渡（按时长使用 `smooth`，低于 30 ms 为 `sudden`；默认 350 ms，与 HA 相同），以及效果：本库的色彩流动（`Color loop`、`Party`、`Pulse`、`Candle flicker`、`Sunrise`、`Sunset`）和 `Stop`。
- **背景灯**（吸顶灯的 `bg_*` 方法）：与上面相同，但没有效果。
- **夜灯**（吸顶灯的月光模式，`active_mode`）：一个开关；开是 `set_power on … 5`，关则回到普通模式。

灯支持什么，来自搜索回答里的 `support` 列表；没有这份列表时（按地址添加的灯），则看 `get_prop` 回答了哪些属性。变化以 `props` 推送到来；驱动在每次连接之后以及每 60 秒读取全部属性，并在 2 秒、5 秒、15 秒后重连，其后每 30 秒一次。

## 这里没有

音乐模式（灯反向连回手机）、`cron_*` 定时器、`set_scene` 与用户给出的自定义流动、`set_name`、HA 的服务 `set_mode` / `start_flow` / `set_*_scene`。一盏灯每条连接大约每分钟接受 60 条命令；驱动不做限速。

测试：`tests/yeelight-*.test.mjs`（在集中测试任务中运行）。
