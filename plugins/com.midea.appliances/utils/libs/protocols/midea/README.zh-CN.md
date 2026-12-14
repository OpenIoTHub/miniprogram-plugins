# midea

[English](README.md)

美的（Midea）家电的局域网协议。发现：固定的 72 字节报文广播到 UDP 6445 与 20086，
设备回答 5a5a 报文（协议 2）或包在 8370 帧里的同样内容（协议 3），解密后有 TCP 端口、
序列号、型号、Wi-Fi 名（含家电类型）和 MAC。控制走 TCP 6444：每条消息是 5a5a 报文
（40 字节头、AES-128-ECB 加密的 AA 帧、md5 签名）；协议 3 先用 token 与 key 握手，之后
每个报文再包一层 8370 帧（AES-256-CBC，SHA-256 签名）。对照 midea-local 15.4.0 与
Home Assistant 的 `midea` 集成，只对照，没有拷贝代码。

协议 3 的 token / key 只能从美的云取得；本库不做云端登录，由用户填写（例如从
midea-local 的命令行工具或别的工具取得）。

依赖：`bytes`、`crypto`、`net`；实体用 `entities`（插件自己拷贝）。

支持的家电：空调（0xAC）、除湿机（0xA1）。其他类型 `discover()` 也会列出
（`supported: false`）。

## API

```js
var midea = require('../../utils/libs/protocols/midea/index.js');

var hub = midea.createHub({
  link: link, store: store, interval: 30000,
  credentials: {   // 协议 3 的 { token, key }，存进 link.config.device(id)
    load: function (deviceId) { /* … */ }, save: function (deviceId, value) { /* … */ }
  },
  onError: function (error, entry) {}
});
var found = await hub.discover();      // [{ deviceId, protocol, host, port, type, model, sn, ssid, mac, subtype, supported }]
try {
  await hub.add(found[0]);
} catch (error) {
  if (error.code === 'needs_token') await hub.add({ ...found[0], token: '…128 位十六进制…', key: '…64 位十六进制…' });
}
```

| 名称 | 说明 |
| --- | --- |
| `createHub(options)` | `link`（或 `connect` + `udp`）、`store`、`credentials`、`interval`、`onError`；接管 `store.handle`。方法 `discover`、`identify(host)`、`add`、`secretOf`、`list`、`close`。不带 `address` 的 `discover()` 在链路的网关没报告能广播时以 `unsupported` 失败。 |
| `scan(udp, { address, timeout, interval, onDevice })` | 向两个端口广播发现报文，按设备 id 去重。 |
| `parseDiscovery(data, host)` | 一个发现回答（`match.broadcast` 启动时 `ha.payload` 可用它解）。 |
| `MideaDevice` | 一条 TCP 连接：`open()`（协议 3 握手）、`request(frame, accept, timeout)`、`onFrame`、`queryAppliance()`、`close()`；10 秒心跳，断开后下一次请求重连。 |
| `protocol` | `packet`、`splitPackets`、`frameOf`、`Session3`（8370 编解码与握手）、`frame`/`parseFrame`（AA 帧）、`applianceBody`、`crc8`。 |
| `ac`、`dehumidifier` | 查询与设置报文体、状态解析、模型（`update`、`set`）与 `attach(store, model, options)`。 |

实体：空调 `climate.midea_<id>`（模式 off/auto/cool/dry/heat/fan_only，16–30 °C 步长 0.5，
风速 silent/low/medium/high/full/auto，摆风 off/vertical/horizontal/both，预设
none/comfort/eco/boost/sleep/away）、室外温度传感器、提示音与负离子开关。除湿机：电源、
童锁、负离子、摆风、提示音开关，模式与风速选择，目标湿度（35–85 %），湿度、温度传感器，
水箱满二元传感器（HA 用 humidifier 实体，实体库没有这个平台）。

错误都是 `name: 'OihError'` 的 `Error`，`code` 为 `timeout`、`auth`、`needs_token`、
`protocol`、`unsupported`、`closed`、`not_found` 或 `bad_request`。
