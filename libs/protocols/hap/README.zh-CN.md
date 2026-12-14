# hap

[English](README.md)

IP 配件的 HomeKit 配件协议（`_hap._tcp`），走 link（sdk/link.js）或容器的 TCP。协议行为对照 aiohomekit 4.0.1，实体对照 Home Assistant 的 `homekit_controller`（64337aea）；两者都只是读来对照，没有拷贝代码。

依赖 `bytes`、`crypto`、`net` 与 `entities`。配对之前调用 `await crypto.random.ready()`（在控制器和存储里，库自己会调用）。

```js
var hap = require('../../utils/libs/protocols/hap/index.js');
```

| 文件 | |
| --- | --- |
| `tlv8.js` | TLV8 编解码（长值在 255 字节处切开，再拼回去），`TYPE`、`METHOD`、`ERROR`、`errorOf(map, stage)`。 |
| `pairing.js` | `setupCode(text, insecure)`、`createIdentity()`、`pairSetup(post, options)`（M1–M6，SRP-6a 3072/SHA-512）、`pairVerify(post, pairing)`（M1–M4，X25519）→ 会话密钥。 |
| `session.js` | `Connection(host, port, { link, route, timeout, requestTimeout })`：HTTP/1.1 请求一次一条，`EVENT/1.0` 消息，`secure(keys)` 之后是 ChaCha20-Poly1305 帧（≤1024 字节，64 位计数器 nonce）。 |
| `client.js` | `pair(options)`、`connect(options)` → `Client`（`accessories()`、`get(ids, flags)`、`put(writes)`、`subscribe(ids, on)`、`listPairings()`、`addPairing()`、`removePairing(id?)`、`on('event'|'close')`）、`identify(options)`，用于尚未配对的配件。 |
| `model.js` | `parse(accessories)` → `{ accessories, characteristics }`，带 `Characteristic.coerce(value)`（format、range、step）。 |
| `discovery.js` | `browse(link)`、`find(link, id)`、`parseTxt`、`fromService`、`fromEndpoint(oih.endpoint)`、`pairWithAuth(ff)`。 |
| `controller.js` | 保持连接的一个已配对配件：每次连接都做 Pair Verify，`ev` 特征走事件，其余轮询（60 秒），重连 0.5 秒 → 60 秒（×1.5），重连前 `locate()`。`write`、`refresh`、`identify`、`unpair`、`close`。 |
| `storage.js` | `identity(link)`、`savePairing(link, pairing, where, name)`、`loadPairing(link, recordId)`、`findRecord`、`listPaired`、`updateAddress`、`forget`。 |
| `entities.js` | HomeKit → libs/entities 的表（`SERVICES`、`CHARACTERISTICS`），`build(db, values, { id, name })`、`read(entry)`、`writesFor(entry, db, service, data, entity)`。 |
| `bridge.js` | `create(store)` → `add(controller, { id, name })`、`remove(id)`：实体、可用性与调用。 |

## 配对与密钥

```js
var identity = await hap.storage.identity(link);          // once per account
var result = await hap.pair({ link: link, host: host, port: port, pin: hap.setupCode('123-45-678'), identity: identity });
var record = await hap.storage.savePairing(link, result, { name: name, host: host, port: port });
var controller = hap.controllerFor(link, record, result);
hap.bridge.create(store).add(controller, { id: result.AccessoryPairingID, name: name });
controller.start();
```

- `link.config` 的 `identity`（账号）：`{ pairingId, ltsk, ltpk }`，十六进制，本控制器的 Ed25519 种子与公钥。
- 每个配件一条设备记录（`link.devices`），hints 为 `{ mdnsType: '_hap._tcp', id, instance, host, port }`；其 config `pairing` 用 aiohomekit 的字段名保存这次配对，因此可以迁入或迁出 Home Assistant 的配置项：`{ AccessoryPairingID, AccessoryLTPK, iOSPairingId, iOSDeviceLTSK, iOSDeviceLTPK, AccessoryIP, AccessoryPort, Connection: 'IP' }`。

## 错误

带 `code` 的 `OihError`：`bad_code`、`insecure_code`、`authentication`（设置码错误，或 Pair Verify 被拒绝：配件忘记了本控制器）、`backoff`、`max_peers`、`max_tries`、`unavailable`、`busy`、`unknown`（TLV 错误，带 `hapError` 与 `retryDelay`）、`pairing_id`、`protocol`、`decrypt`、`timeout`、`closed`、`not_paired`（HTTP 470）、`http_<status>`、`write`（带 `failed` 行）、`no_link`、`unsupported`、`bad_request`。

## 实体

与 Home Assistant 的平台一致：灯泡 → 灯（onoff/brightness/color_temp/hs，mireds ↔ 开尔文，亮度 ×255/100），开关与插座 → 开关（`outlet_in_use`），水龙头与阀门 → 以 Active 为开关（阀门属性 `in_use`、`is_configured`、`remaining_duration`），恒温器与加热制冷器 → climate，车库门 → cover（`garage`），窗帘与窗户 → 带位置和倾角的 cover，锁机构 → 锁，风扇、风扇 v2 与空气净化器 → 风扇（风速范围 min+1..max、方向、摆动、预设 `auto`），移动/接触/烟雾/一氧化碳/占用/泄漏 → binary_sensor，电池 → sensor 或低电量 binary_sensor，温度/湿度/光照/CO2 传感器 → sensor。特征实体：传感器之外的温度与湿度、CO2 浓度、空气质量与各项浓度、滤芯寿命、空气净化器状态（enum）、更换滤芯、低电量、故障（binary_sensor）、锁的物理控制与静音（switch）、设定时长（number）、温度显示单位与空气净化器模式（select）、识别（button）。

目前还没有映射：安防系统、加湿除湿器、电视与输入源、摄像头与门铃、无状态可编程开关（事件）、灌溉系统、百叶、厂商特征（Eve、Ecobee、Aqara，……）、Thread（`_hap._udp`）与蓝牙配件。
