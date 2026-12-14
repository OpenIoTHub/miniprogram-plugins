# broadlink

[English](README.md)

Broadlink 设备的局域网协议：UDP 80。发现是向广播地址发 0x30 字节的 hello，设备回答
型号（product id）、MAC、名称和是否锁定；控制帧头 0x38 字节，载荷 AES-128-CBC 加密：
先用协议的初始密钥认证（0x65），之后用设备给的会话密钥和 id。对照 broadlink-async
1.4.1 与 Home Assistant 的 `broadlink` 集成，只对照，没有拷贝代码。

依赖：`bytes`、`crypto`；实体用 `entities`（插件自己拷贝）。

支持的家族（`types.js`，型号表取自 broadlink-async）：

| 家族 | 设备 | 能力 |
| --- | --- | --- |
| `rmmini`、`rmminib`、`rm5plus` | RM mini 3 等 | 学习、发送红外码 |
| `rmpro` | RM pro / RM 2 | 红外、射频（扫频学习）、温度 |
| `rm4mini`、`rm4pro` | RM4 系列 | 红外（pro 加射频）、温度与湿度（带传感线的型号） |
| `sp1`、`sp2`、`sp2s`、`sp3`、`sp3s`、`sp4`、`sp4b` | SP 插座 | 开关、夜灯（sp3/sp4）、功率与电量（sp2s/sp3s/sp4b） |
| `a1` | A1 环境精灵 | 温度、湿度、光照、空气质量、噪声 |

## API

```js
var broadlink = require('../../utils/libs/protocols/broadlink/index.js');

var hub = broadlink.createHub({
  link: link, store: store, interval: 60000,
  codes: {   // 码库：HA 的格式 { 遥控器: { 命令: base64 | [base64, …] } }
    load: function (mac) { return link.config.get('codes.' + mac); },
    save: function (mac, library) { return link.config.set('codes.' + mac, library); }
  },
  onError: function (error, entry) {}
});
var found = await hub.discover();           // [{ devtype, mac, name, locked, host, port, type }]
var entry = await hub.add(found[0]);        // 或 { host }：先单播 hello
var learning = hub.learn(entry.mac, { kind: 'ir', onStep: function (s) {} });
var code = await learning;                  // base64；learning.cancel() 取消
await hub.saveCode(entry.mac, '客厅电视', '电源', code);
```

| 名称 | 说明 |
| --- | --- |
| `createHub(options)` | 接管 `store.handle`。`discover`、`add`、`learn`、`saveCode`、`removeCode`、`sendCommand`、`list`、`close`。轮询 60 秒（A1 10 秒），连续 3 次失败才标为不可用（同 HA）。不带 `address` 的 `discover()` 在链路的网关没报告能广播时以 `unsupported` 失败。 |
| `scan(udp, { address, timeout, interval, onDevice })` | 广播 hello（默认 255.255.255.255），每秒重发，按 MAC 去重。 |
| `hello(options)` / `parseHello(data, host, port)` | hello 报文与回答解析（`match.broadcast` 启动时 `ha.payload` 可用它解）。 |
| `BroadlinkDevice` | `auth()`、`request(type, payload)`（1 秒重发，10 秒超时，按计数匹配回答，会话失效时重认证一次）、`sendData`、`learn`、`enterLearning`/`checkData`/`sweepFrequency`/`checkFrequency`/`findRfPacket`/`cancelLearning`、`rmSensors`、`getState`/`setState`/`getEnergy`、`a1Sensors`。 |
| `lookup(devtype)` | 型号表：`{ family, model, manufacturer, kind, … }`，不支持的为 null。 |

实体：每台 RM 一个设备（带温湿度传感器），码库里的每个遥控器是一个子设备，每条命令一个
`button.broadlink_<mac>_<遥控器>_<命令>`（按下即发送；列表码依次轮换发送，同 HA）；插座
`switch.broadlink_<mac>`、`switch.broadlink_<mac>_night_light` 与功率、电压、电流、累计电量
传感器；A1 的五个传感器。

错误都是 `name: 'OihError'` 的 `Error`，`code` 为 `timeout`、`auth`、`locked`、`device`
（`deviceCode` 为设备错误码）、`unsupported`、`protocol`、`cancelled`、`not_found`、
`bad_request` 或 `closed`。
