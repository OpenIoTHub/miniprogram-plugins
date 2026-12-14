# libs/protocols/miio

[English](README.md)

小程序用的小米 miIO 局域网协议：UDP 端口 54321，报文用设备 token 加密。依赖 `bytes` 与 `crypto`（MD5、AES-128-CBC）。对照 python-miio 0.5.12 与 Home Assistant 的 `xiaomi_miio`（`64337aea`）编写；两边的代码都没有拷贝。

```js
var miio = require('../../utils/libs/protocols/miio/index.js');

miio.open(link).then(function (udp) {               // the link's datagram channel, or wx.createUDPSocket
  return miio.discover(udp, { timeout: 3000 }).then(function (found) {
    // [{ host, port, deviceId, stamp, token }] — token only from devices not set up yet
    var device = new miio.Device({ transport: udp, host: found[0].host, token: '0123…' });
    return device.info().then(function (info) {      // { model, fw_ver, mac, … }
      var driver = miio.attach({ device: device, store: store, model: info.model, info: info });
      return driver.refresh();
    });
  });
});
```

| 文件 | |
| --- | --- |
| `packet.js` | 32 字节的头，`hello()`，`encode(keys, deviceId, stamp, payload)`，`decode(keys, packet)`，`parseHello`，`parseJson`（修补某些固件写出的 JSON），`keys(token)`：key = MD5(token)，iv = MD5(key ‖ token) |
| `transport.js` | `open(link, { route })`：一个 UDP 套接字，`send(host, port, data)`、`onMessage`、`close()`，`broadcast` / `multicast` 来自网关的能力（未知时为 null） |
| `device.js` | `Device`：`handshake()`、`send(method, params)`（超时时用新的 hello 重试，遇到 -9999 时换一个新 id）、`info()`、`getProp(names, batch)`、`getProperties([{ siid, piid, key }])`、`setProperties([{ siid, piid, value }])`、`action(siid, aiid, inputs)` |
| `discovery.js` | `discover(transport, { address, hosts, timeout, onFound })`，`parseInstance(name)` 用于 `_miio._udp` 名称（`zhimi-airpurifier-mb3_miio123` → 型号和设备 id） |
| `models.js` | 规格：一个型号家族的 miIO 与 MIoT 属性，以及它的实体（见下）。`specOf(model)` |
| `driver.js` | `attach({ device, store, model, info, deviceId, name, room, interval, handle, onError, onUpdate })`：放进 libs/entities 的 store 的实体、轮询、调用 |

## 请求

一条请求是 JSON 形式的 `{"id", "method", "params"}`，加密后发出；回答带着同一个 id，以及 `result` 或 `error`。请求的 stamp 是设备上一次的 stamp，加上此后经过的秒数，再加一。发往同一台设备的请求一次只走一条。id 从随机值开始，到 9999 回绕；设备已经见过的 id，会从缓存回答，或者回答 -9999，之后 id 跳 100。设备会忽略 token 不对的请求，所以错误的 token 表现为 `timeout`；校验和对不上的回答是 `checksum`。

MIoT 这条路径是通用的：规格（[miot-spec.org](https://miot-spec.org)）上的任何型号，只要知道它的 `siid` / `piid` / `aiid`，都可以用 `getProperties`、`setProperties` 和 `action` 读写；`models.js` 只为下面这些型号给它们起了名字。

## 型号

| 规格 | 型号 | 实体 |
| --- | --- | --- |
| 插座（`power`） | `chuangmi.plug.m1`、`m3`、`v2`、`hmi205`、`hmi206`、`hmi208` | 开关、温度 |
| 插座（`on`） | `chuangmi.plug.v1`、`v3` | 开关、USB 开关、温度 |
| 插线板 | `qmi.powerstrip.v1`、`zimi.powerstrip.v2` | 开关、温度、功率 |
| MIoT 插座 | `chuangmi.plug.212a01`、`cuco.plug.*` | 开关（服务 2，属性 1） |
| 飞利浦灯 | `philips.light.bulb`、`candle`、`candle2`、`downlight`、`ceiling`、`zyceiling` | 带亮度与色温的灯（cct 1–100 = 333–175 mired，与 HA 相同） |
| 飞利浦单色灯 | `philips.light.mono1`、`hbulb` | 带亮度的灯 |
| 净化器（miIO） | `zhimi.airpurifier.v1`–`v7`、`m1`、`m2`、`ma1`、`ma2`、`sa1`、`sa2`、`mc1`、`mc2` | 带预设 Auto / Silent / Favorite / Idle 的风扇，PM2.5、湿度、温度、滤芯、喜爱档位、蜂鸣器、童锁、LED |
| 净化器（MIoT） | `zhimi.airpurifier.ma4`、`mb3`、`va1`、`vb2` | 带预设、并把三个手动档表示为百分比的风扇，PM2.5、湿度、温度、滤芯、喜爱档位、蜂鸣器、童锁 |
| 净化器 3C | `zhimi.airpurifier.mb4`、`zhimi.airp.mb4a` | 带预设的风扇，PM2.5、滤芯、喜爱风速、蜂鸣器、童锁 |
| 扫地机 | `rockrobo.vacuum.*`、`roborock.vacuum.*` | 扫地机（开始、暂停、停止、回充、定点、定位、按型号的风速预设、发送命令）、电池、上次面积 |
| 其他 | | 型号作为一个传感器；命令用 `Device.send` |

只有设备上报了对应属性时，可选实体才会出现。

## 这里没有

- 从小米云取得的 token（需要用户的小米账号）：由用户自己填入。从账号里读取 token 的工具在本仓库之外。
- 网关（`lumi.gateway.*`）及其 Zigbee 子设备、加湿器、风扇、空气检测仪、加热器：它们的规格可以加进 `models.js`。

测试：`tests/miio-*.test.mjs`（在集中测试任务中运行）。
