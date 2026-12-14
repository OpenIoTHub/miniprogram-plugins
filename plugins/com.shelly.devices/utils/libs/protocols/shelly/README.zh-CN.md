# `protocols/shelly`

[English](README.md)

各代 Shelly 设备。对照 Home Assistant 的 `shelly` 集成（提交 `64337aea`）及其锁定的库 `aioshelly` 14.8.0 编写。两边的代码都没有拷贝。依赖 `net` 与 `bytes`。

```js
var net = require('../../utils/libs/net/index.js');
var entities = require('../../utils/libs/entities/index.js');
var shelly = require('../../utils/libs/protocols/shelly/index.js');

var client = net.create(link, { maxSockets: 1 });
var store = entities.createStore({ optimistic: true });
var address = shelly.addressOf(oih.endpoint);          // { host, port, coapHost }

shelly.connect({
  client: client, store: store, link: link,
  host: address.host, port: address.port, coapHost: address.coapHost,
  auth: { username: 'admin', password: '…' },          // or null
  onState: function (state) { /* { phase, transport, error } */ },
}).then(function (device) {
  store.handle(function (call) { return device.handle(call); });
});
```

## 代际

任何设备上的 `GET /shelly` 都不需要密码。没有 `gen` 成员时是第一代；否则 `gen` 为 2（Plus、Pro）、3 或 4，它们说的是同一套 RPC。

| | 第一代 | 第二代及以后 |
| --- | --- | --- |
| 读取 | `GET /settings`、`GET /status` | `Shelly.GetDeviceInfo`、`Shelly.GetConfig`、`Shelly.GetStatus` |
| 控制 | `/relay/N?turn=`、`/roller/N?go=`、`/light/N`、`/color/N`、`/white/N` | `Switch.Set`、`Cover.*`、`Light.Set`、`RGB.Set`、`RGBW.Set`、`CCT.Set`、`RGBCCT.Set`、`Boolean.Set`、`Number.Set`、`Enum.Set`、`Button.Trigger` |
| 变化 | CoIoT（CoAP，UDP 5683）：经 `datagram({ listen })` 听到的多播组，否则经 `datagram` 询问 `/cit/s`，否则每 5 秒轮询 `/status` | WebSocket `/rpc` 上的 `NotifyStatus`、`NotifyFullStatus`、`NotifyEvent`；每 60 秒一次 `Shelly.GetStatus`，WebSocket 断开期间每 5 秒走 HTTP |
| 密码 | HTTP Basic，用户名任意 | 用户 `admin`；RPC 帧里的 SHA-256 摘要（WebSocket），或 HTTP Digest（`POST /rpc`） |

### CoIoT

设备把状态多播到 `224.0.1.187:5683`：有变化时立刻发送，否则大约每 15 秒一次。`coiot.open(link)` 用下面两种方式之一取得，同一次启动里的设备共用这份结果：

- **听到**（`transport: "multicast"`）：`link.info().capabilities` 有 `multicast` 时，`link.datagram({ listen: '224.0.1.187:5683' })` 在网关（或手机）上加入该组。经过网关时发送方是 `0.0.0.0:0`，于是报文按设备选项匹配到设备（3332，`type#id#revision`，MAC 地址末六位十六进制），只有一台时才按发送方地址匹配。然后每 60 秒读一次 `/status` 作为核对。
- **问到**（`transport: "coiot"`）：否则，在已知设备自己的 IPv4 地址时，每 3 秒经普通 `datagram` 套接字（不加入该组）向它发一次 `/cit/s` 的 CoAP GET。`/status` 每 30 秒一次。
- **轮询**（`transport: "http"`）：两种都没有，或者一直没有数据时（50 秒没有多播，12 秒没有回答），每 5 秒读一次 `/status`。

监听会失败，库不声不响地退回，错误为 `unsupported`（没有 `multicast` 能力、iPhone 在自己的网络上、应用比多播监听更旧）或 `gateway`（无法加入该组）。小程序不必为此声明 `requires.host: ["link-multicast"]`：否则较旧的应用会拒绝打开它，而不是改为轮询。

这些值（`G`，`[[channel, id, value], …]`）立刻写入实体：描述（第一次读取之后经 HTTP 取 `/cit/d`，否则经 CoAP 询问）为每个值命名，`coiot.toStatus` 把它们变成所对应的 `/status` 成员（`relays[n].ison`、`meters[n].power`、`rollers[n].current_pos`、`lights[n].brightness`、`tmp.tC`、`bat.value`，……）。某个值变了、却对不上这种成员时，会触发一次 `/status` 读取。经过服务器时，同时到达的数据报可能合成一块；`coiot.decodeAll` 在每个 JSON 载荷之后切开，丢掉读不懂的部分，下一次通告或这一轮轮询会补上。

休眠的电池设备（H&T、Door/Window、Flood）只在醒来时回答 HTTP。在组上听到它们时不轮询：报告会更新实体，一次失败的读取之后再来的报告会触发一次新的读取，读取失败则保留上次的值。没有该组时，它们与其他设备一样被轮询，休眠期间不可用。

## 成员

| | |
| --- | --- |
| `probe(client, host, port)` | `{ gen, model, app, mac, id, name, auth, firmware, raw }` |
| `connect(options)` | 见上；resolve 为 `{ gen, info, state, handle(call), refresh(), setAuth(auth), close() }`。`state.phase` 为 `connecting`、`online`、`offline` 或 `auth`（需要密码，或密码错误）。选项还有 `name`、`onEvent(event)`（RPC 的 `NotifyEvent`）、`coiot`（多台设备共用的一个 `coiot.Channel`）。 |
| `addressOf(endpoint)` | HTTP 用的 `{ host, port }`，以及 `coapHost`，即设备的 IPv4 地址（不是环回地址时的 `ha.host`、`remoteHost` 或 `host`），否则为 null |
| `discover(link, { mac, instance, timeout })` | 用 mDNS 再次找到一台设备（先 `_shelly._tcp`，然后是名为 `shelly*` 的 `_http._tcp` 实例）：`{ host, port, name, type }`，或 null |
| `coiot` | `encodeRequest(path)`、`decode(bytes)` → `{ type, code, device, payload }`、`decodeAll(bytes)` → 一块里的各条消息、`statusValues(payload)`、`describe(payload)`（`/cit/d` 的）、`toStatus(sensors, values)`、`applyStatus(status, patch)`、`listen(link)` → 多播通道或 null、`open(link, { ask, listen })` → `Channel`（`request(host, path)`、`listening()`、`subscribe(host, mac, fn)`、`close()`）或 null |
| `rpc` | `RpcClient`（`open`、`call`、`onNotification`、`onClose`、`setPassword`、`close`）、`Digest` |
| `rpcEntities.describe(device)`、`blockEntities.describe(device)` | 一份配置与状态的实体描述，供测试用 |

错误是带 `code` 的 `OihError`：`unauthorized`、`rpc`（带 `rpcCode`）、`timeout`、`closed`、`protocol`，以及 `net` 的那些错误。

## 实体

实体 id 是 `<domain>.shelly_<mac>_<component>_<id>[_<value>]`，MAC 为小写十六进制，因此多台设备可以放进同一个 store。

- **第二代**：`switch:N`（用电类型为 `light` 时是灯）、`cover:N`（有 `pos_control` 时有位置，有 `slat.enable` 时有倾角）、`light:N`、`cct:N`、`rgb:N`、`rgbw:N`、`rgbcct:N`，虚拟的 `boolean`、`number`、`enum`、`button`，`input:N`（类型 `switch` 为二元传感器，`analog` 与 `count` 为传感器），`smoke`、`flood`、`cloud`；`switch`、`cover`、灯、`pm1`、`em1`、`em1data`、`em`（分相与合计）、`emdata` 的功率、视在功率、电压、电流、功率因数、频率、电能与反向电能（kWh）传感器，以及 `temperature`、`humidity`、`illuminance`、`voltmeter`、`devicepower`、`wifi`。
- **第一代**：继电器（电器类型为 `light` 时是灯；卷帘模式下没有）、卷帘、灯（彩色或白光模式的 RGBW2、兼有彩色与白光的灯泡、Duo 与调光器）、电表与 emeter、非点动的输入、设备温度、温度、湿度、照度、电池、门、移动、水浸、烟雾、外接传感器、Wi-Fi 信号、云。

这里还没有：恒温器与 TRV、BLU 设备与 BLE 配网、脚本、固件更新、休眠的第二代设备所用的出站 WebSocket，以及作为实体的按钮事件（`onEvent` 会把它们传出去）。
