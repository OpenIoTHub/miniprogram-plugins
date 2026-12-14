# `protocols/esphome`

[English](README.md)

ESPHome 的原生 API，TCP 端口 6053。对照 Home Assistant 的 `esphome` 集成（提交 `64337aea`）及其锁定的库 `aioesphomeapi` 46.30.0 编写。两边的代码都没有拷贝。依赖 `bytes`、`net`、`crypto` 与 `entities`。

```js
var link = require('../../utils/link.js').of(oih.context);
var entities = require('../../utils/libs/entities/index.js');
var esphome = require('../../utils/libs/protocols/esphome/index.js');

var store = entities.createStore({ optimistic: true });
var device = new esphome.Device({
  link: link, store: store, deviceId: record.id,
  host: 'kitchen.local', port: 6053,
  psk: 'base64 of 32 bytes',                 // or null for plaintext
  name: 'kitchen',                           // refuse another device at the address
  resolve: function () { /* find it again, e.g. over mDNS: { host, port } */ },
});
device.on('status', function (event) { /* connecting, online, offline, failed + error */ });
device.start().then(function (info) { /* DeviceInfoResponse */ }, function (error) {
  // error.code: requires_encryption, invalid_key, plaintext, bad_name, … (see errors.js)
});
```

## 连接

| | 明文 | 加密（Noise） |
| --- | --- | --- |
| 帧 | `0x00`，varint 长度，varint 类型，protobuf | `0x01`，u16 长度，正文；正文是加密后的 u16 类型、u16 长度、protobuf |
| 开始 | 立刻发送 Hello | ClientHello `01 00 00` 与第一条握手消息；设备回答 ServerHello（协议 1、它的名称与 MAC）以及握手（首字节为 0，或一段错误文本） |
| 对端不符 | 设备回答 `0x01`：`requires_encryption` | 设备回答 `0x00` 或关闭连接：`plaintext` |

握手是 `Noise_NNpsk0_25519_ChaChaPoly_SHA256`，prologue 为 `NoiseAPIInit\0\0`（`crypto.noise.esphome(psk)`）。它需要安全随机数：连接会先等待 `crypto.random.ready(link)`，容器没有、link 也给不出时以 `no_random` 失败。设备报出的 “Handshake MAC failure” 是 `invalid_key`。

握手之后：带 API 1.19、`clientInfo` 为 “OpenIoTHub” 的 `HelloRequest`。主版本高于 2 的设备会被拒绝（`api_version`）。密码认证（消息 3 和 4）已在 ESPHome 2026.1.0 移除，不再发送。每 20 秒发出一个 `PingRequest`；90 秒没有收到设备的任何数据时，连接以 `timeout` 关闭。设备的 `PingRequest`、`GetTimeRequest` 和 `DisconnectRequest` 都会得到回答。

`device.js` 一并读取 `DeviceInfoRequest` 与 `ListEntitiesRequest`，然后发送 `SubscribeStatesRequest`。连接丢失后 1 秒再试，间隔加倍直到 60 秒，每次尝试前调用 `resolve()`；`isFatal()` 的错误（密钥错误、需要或不需要加密、另一台设备、没有随机数）会停止重试，直到 `retry()`，例如在 `setKey()` 之后。

## 成员

| 成员 | |
| --- | --- |
| `Device(options)` | `start()`、`stop()`、`retry()`、`setKey(psk)`、`handle(call)`、`owns(entityId)`、`send(name, fields)`、`on('status' \| 'info' \| 'message', fn)`；`status`、`info`、`connection`、`mapper` |
| `Connection(options)` | 一条连接：`open()`、`send(name, fields)`、`request(name, fields, response)`、`deviceInfo()`、`deviceCapabilities()`、`listEntities()`、`subscribeStates()`、`disconnect()`、`close(error)`、`atLeast(major, minor)`、`on('message' \| 'close', fn)` |
| `Mapper(store, options)` | store 里的 ESPHome 实体：`setDevice(info)`、`setEntities(list, services, api)`、`state(name, message)`、`setAvailable(bool)`、`call(call, send)` |
| `BluetoothProxy(device)` | `features()`、`supported(bit)`、`advertisements(listener)`、`connectionsFree(listener)`；`connect`、`disconnect`、`services`、`read`、`write`、`readDescriptor`、`writeDescriptor`、`notify` 目前以 `unsupported` reject（task C1） |
| `discover(link, { timeout })` | 对 `link.mdns('_esphomelib._tcp')` 的每台设备做 `describe()` |
| `describe(found)` | 一条 mDNS 回答或一个已发现的端点，为 `{ name, host, port, mac, friendlyName, version, platform, board, encrypted }`；`encrypted` 来自 TXT 成员 `api_encryption` |
| `validKey(text)` | 一个密钥是不是 32 字节的 base64 |
| `messages` | `BY_ID`、`BY_NAME`、`TYPES`、`ENTITY_KINDS`、`STATE_KINDS`：api.proto 的 protobuf 消息，形如 `[number, name, type, flags]` |
| `isFatal(error)`、`EspError(code, message)` | 错误（errors.js） |

## 实体

与 HA 的各平台一样，使用 HA 的状态、属性、`supported_features` 和服务。实体 id 是 `<platform>.<object_id 或名称的 slug>`，冲突时把 key 的十六进制接在后面；子设备（`DeviceInfoResponse.devices`）的实体属于它们自己的 store 设备，`<deviceId>:<子设备 id>`。默认禁用的实体会被略去，除非 `includeDisabled`。没有连接时实体不可用，状态二元传感器除外：它保持可用，并转为关闭。

| ESPHome | 平台 | 说明 |
| --- | --- | --- |
| binary_sensor、sensor、switch、button、number、select、lock、cover、valve、fan、light、climate、media_player | 相同 | HA 的 `light.py`、`climate.py`、`fan.py`、`cover.py`、`media_player.py` 的色彩模式、标志与命令；旧版 API 按 HA 的方式处理 |
| text_sensor | sensor | 文本状态 |
| siren | switch | 只有开和关，没有音调 |
| text、date、time、datetime | sensor | 只读文本（密码文本显示为圆点；datetime 是时间戳） |
| event | sensor | `device_class: enum`，最近一次事件类型 |
| update | binary_sensor | `device_class: update`，有更新的版本时为开 |
| alarm_control_panel、water_heater | sensor | 只读：报警状态；当前温度 |
| 没有参数的用户定义动作 | button | `ExecuteServiceRequest` |
| camera | — | 略去 |

libs/entities 还没有 text、date、time、datetime、event、update、siren、alarm_control_panel 和 water_heater 的平台；等有了，它们会移到那边。
