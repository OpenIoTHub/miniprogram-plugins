# gree

[English](README.md)

格力（Gree）空调的局域网协议：UDP 7000 上的 JSON，`pack` 字段加密。旧模块用
AES-128-ECB（cipher 1），新固件用 AES-128-GCM（cipher 2，固定 nonce 与附加数据，
`tag` 字段带认证标签）。扫描和绑定用协议的通用密钥，绑定得到的设备密钥用于之后的
状态和命令。协议与空调模型对照 greeclimate 4.3.1，实体对照 Home Assistant 的
`gree` 集成（climate 与 5 个 switch）。只对照，没有拷贝代码。

依赖：`bytes`、`crypto`；实体用 `entities`（插件自己拷贝）。

## API

```js
var gree = require('../../utils/libs/protocols/gree/index.js');

var udp = gree.wrap(await link.datagram());        // 一个通道给扫描和所有设备共用
var found = await gree.scan(udp, { timeout: 4000 }); // [{ mac, name, brand, model, version, host, port, cipher }]

var device = new gree.GreeDevice({ udp: udp, host: info.host, mac: info.mac, key: saved.key, cipher: saved.cipher });
if (!device.bound()) await device.bind();           // { key, cipher }，存进 link.config.device(id)
var ac = new gree.AirConditioner(device);
var view = gree.attach(store, ac, { deviceId: 'gree-' + info.mac, info: info, interval: 60000 });
store.handle(view.handle);
await view.refresh();
```

插件页面一般直接用 `createHub`（多台设备、绑定、密钥保存、轮询、实体调用都在里面）：

```js
var hub = gree.createHub({
  link: link, store: store, interval: 60000,
  keys: { load: function (mac) { /* config.device(id).get('gree') */ }, save: function (mac, value) { /* … */ } },
  onError: function (error, entry) {}
});
var found = await hub.discover();
await hub.add(found[0]);          // 或 { host }：先单播扫描问出 MAC
hub.keyOf(mac);                   // 本次绑定得到的 { key, cipher }，新建记录后存进 config.device(id)
```

| 名称 | 说明 |
| --- | --- |
| `createHub(options)` | `link` 或 `udp`、`store`、`keys`、`interval`、`onError`；接管 `store.handle`。方法 `discover`、`add`、`keyOf`、`list`、`close`。已存密钥读状态超时时重新绑定一次。不带 `address` 的 `discover()` 在链路的网关没报告能广播时以 `unsupported` 失败。 |
| `wrap(channel)` | 把 `link.datagram()` 的通道包成 `{ send, subscribe, close }`；同一通道只包一次。 |
| `scan(udp, { address, timeout, interval, onDevice })` | 广播（默认 255.255.255.255）`{"t":"scan"}`，按 MAC 去重收集回答。 |
| `parseScanReply(data, host, port)` | 一个扫描回答（`match.broadcast` 启动时 `ha.payload` 也能用它解）。 |
| `GreeDevice` | `hello()`、`bind(cipher?)`（先 cipher 1，超时再 cipher 2）、`status(columns)`、`command({ name: value })`、`bound()`、`close()`。请求串行，2 秒重发，8 秒超时。 |
| `AirConditioner` | greeclimate 的属性模型：`update()`、`set()`/`push()`、`hvacMode()`、`targetTemperature()`（含华氏换算）、`currentTemperature()`（TemSen 偏移 40 的学习）、风速、预设、上下与左右摆风、`firmware()`。 |
| `attach(store, ac, options)` | 加入 climate 与 switch 实体并执行调用；返回 `{ refresh, handle, entityIds, close }`。`interval` 为轮询间隔（HA 为 60 秒）。 |
| `protocol` | 编码细节：`encryptPack`/`decryptPack`、`envelope`/`encode`/`decode`、`parseProperties`、`fahrenheitRecord`/`toUnits`。 |

实体：`climate.gree_<mac>`（hvac 模式 auto/cool/dry/fan_only/heat/off，目标温度步长 1，
风速 6 档，预设 eco/away/boost/none/sleep，上下摆风 12 档，左右摆风 7 档），
`switch.gree_<mac>_{panel_light,quiet,fresh_air,xfan,health_mode}`。

错误都是 `name: 'OihError'` 的 `Error`，`code` 为 `timeout`、`bind`、`not_bound`、
`decrypt`、`protocol`、`bad_request`、`unsupported` 或 `closed`。
