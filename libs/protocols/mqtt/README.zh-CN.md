# `protocols/mqtt`

[English](README.md)

一个 MQTT 3.1.1 客户端（CONNECT 可带用户名和密码、遗嘱、保活，SUBSCRIBE 与 UNSUBSCRIBE，QoS 0 和 1 的 PUBLISH，保留消息，以及重连），走 TCP、TLS、WebSocket 或安全 WebSocket；另有两套发现协议，把设备通告的内容变成 `libs/entities` 这个 store 里的实体：

- Home Assistant 的 MQTT 发现（`homeassistant/<component>/…/config`），Zigbee2MQTT、ESPHome（MQTT 模式）、Tasmota（SetOption19 为 1）、OpenMQTTGateway、Shelly 以及许多其他设备都这样发送；
- Tasmota 自己的发现（`tasmota/discovery/<MAC>/…`，自 Tasmota 9.2 起的默认方式）。

对照 MQTT 3.1.1 标准（OASIS，2014）、paho-mqtt 2.1.0、Home Assistant 的 `components/mqtt`（提交 `64337aea`）和 HATasmota 0.11.0 编写。它们的代码都没有拷贝。依赖 `bytes` 与 `net`；发现接收一个 store 对象，本身不需要 `entities`。不支持 MQTT 5。

```js
var link = require('../../utils/link.js').of(oih.context);
var entities = require('../../utils/libs/entities/index.js');
var mqtt = require('../../utils/libs/protocols/mqtt/index.js');

var client = mqtt.connect(link, {
  host: '192.168.1.10', port: 1883,           // transport: 'tcp' (default), 'tls', 'ws', 'wss'
  username: 'oih', password: 'secret',
  will: { topic: 'oih/status', payload: 'offline', retain: true },
});
client.on('state', function (state) { /* idle, connecting, connected, waiting, ending, closed */ });
client.on('end', function (info) { /* gave up: info.error.code is forbidden, unsupported, … */ });

var off = client.watch('zigbee2mqtt/+/availability', function (message) {
  console.log(message.topic, message.text(), message.retain);
});
client.publish('oih/status', 'online', { qos: 1, retain: true });

var store = entities.createStore();
var discovery = mqtt.attach(client, store, { ha: true, tasmota: true });
// store.list(), store.groups(), store.call('light.kitchen', 'turn_on', { brightness: 128 })
```

## 传输

`transport` 选定字节流（`transport.js`）；`mqtt.check(link, options)` 在什么都不打开的情况下说明一项设置在这个容器里能否工作（`{ ok, route, code?, message? }`），供设置页使用。`mqtt.linkHasTls(link)` 就是 `link.supports('tls')`，再加上周围的检查（有 link、有 `tcp` 通道）：应用会不会在 link 上建立 TLS 连接。页面可以据此把 TLS 置灰，并说明应用需要更新。

提供 TLS 的小程序不应只为它声明 `requires.host: ["link-tls"]`：那会让整个小程序在较旧的应用上打不开，而那些应用上明文 MQTT 和 WebSocket 仍然可用。改为在运行时检查，如上。

| `transport` | 默认端口 | 方式 |
| --- | --- | --- |
| `tcp` | 1883 | libs/net 的 `net.connect`：经 link，或由容器直接连接（`route`：`auto`、`link`、`direct`） |
| `tls` | 8883 | libs/net（1.1.0）在 link 上的 `net.connect(link, host, port, { tls })`：由应用建立 TLS 连接，再交出明文字节。需要 `link.supports('tls')`：没有这项能力，或 `route: 'direct'` 时，客户端在连接之前就以 `unsupported` 结束（"this version of the OpenIoTHub app cannot open TLS connections yet …"）。`options.tls` 原样交给 link：`true` 或 `'verify'`（默认）、`'insecure'`（自签名的 broker），或 `{ mode, serverName, alpn, cert, key }`（客户端证书）。证书校验不通过时，客户端以 `tls_certificate` 结束；其他握手失败是 `tls_handshake`，并且会再试。证书在 `client.stream.peerCertificate`（DER）上，用来做证书钉扎 |
| `ws` | 80 | libs/net 的 `net.webSocket`（`path`，默认 `/`；`protocols`，默认 `['mqtt']`；`headers`） |
| `wss` | 443 | 有 `link.supports('tls')` 时：在 link 上 `net.webSocket(link, { …, tls })`，`options.tls` 与 `tls` 相同（`Host` 头携带 `tls.serverName` 或主机名），并设置 `client.stream.peerCertificate`。没有这项能力时，`route: 'auto'`（默认）和 `'direct'` 使用容器的 `wx.connectSocket`（它总是校验证书；不使用 `options.tls`），`route: 'link'` 则以 `unsupported` 结束 |

broker 通常在某个路径上提供 WebSocket：Mosquitto 在它自己的监听器上接受任意路径，EMQX 和 HiveMQ 在 `/mqtt`。

## 客户端

`new mqtt.Client(link, options).start()`，或 `mqtt.connect(link, options)`。`link` 是 `sdk/link.js` 的对象，或 null（只做直接连接）。

| 选项 | 默认 | |
| --- | --- | --- |
| `host`、`port`、`transport`、`route`、`tls`、`path`、`protocols`、`headers` | | 见「传输」 |
| `clientId` | `oih-` 加 12 位十六进制 | |
| `username`、`password` | 无 | 有密码就必须有用户名（MQTT 3.1.1） |
| `keepalive` | 60 | 秒；0 关闭 ping |
| `cleanSession` | true | false：离开期间 broker 保留订阅和 QoS 1 消息 |
| `will` | 无 | `{ topic, payload, qos, retain }` |
| `protocolVersion` | 4 | MQTT 3.1 的 broker 用 3（`MQIsdp`） |
| `reconnect` | true | false，或以毫秒为单位的 `{ min, max }`（默认 1000 到 30000，加倍，带抖动） |
| `connectTimeout` | 10000 | 流和 CONNACK 的毫秒数 |
| `maxPacket` | 4 MiB | broker 发来更大的包会关闭连接（`too_large`） |
| `queueLimit` | 100 | 离线期间保留的 QoS 0 消息条数 |

方法：

- `subscribe(filters, { qos })` — 一个过滤器、一个列表，或 `{ filter: qos }`。resolve 为 `[{ topic, qos }]`（已授予）；broker 拒绝了其中一条时 reject `refused`。没有保留会话时，每次重连之后都会重新订阅。
- `unsubscribe(filters)`。
- `watch(filter, listener, { qos })` — 对匹配的消息调用 `listener(message)`；某个过滤器的第一个监听者会去订阅，最后一个移除后取消订阅。返回用来移除该监听者的函数。同一个过滤器只用 `watch` 或 `subscribe` 其中之一。
- `publish(topic, payload, { qos: 0 | 1, retain })` — `payload`：文本、字节（`Uint8Array`、`ArrayBuffer`）、数字或布尔（按文本），其他值按 JSON。QoS 0 在写入或入队时 resolve；QoS 1 在得到确认时 resolve，并在重连之后重发（DUP），直到被确认。
- `opened()` — 已连接时 resolve。
- `reconnectNow()` — 跳过等待（例如在页面的 `onShow` 里）。
- `end()` — DISCONNECT（broker 丢弃遗嘱），关闭，并 reject 还在等待的调用。

事件（`on(name, listener)` 返回移除它的函数）：`state`、`connect`（`{ sessionPresent }`）、`close`（`{ error }`）、`reconnect`（`{ attempt, delay, error }`）、`message`（每一条消息）、`error`、`end`（`{ error }`）。`Message` 有 `topic`、`payload`（`Uint8Array`）、`qos`、`retain`、`dup`、`text()` 和 `json()`。

来自 broker 的 QoS 2 消息会得到回答（PUBREC、PUBCOMP）并投递一次；客户端从不以 QoS 2 发布。

### 错误

带 `code` 的 `OihError`：

| 代码 | 何时 | 是否再试 |
| --- | --- | --- |
| `bad_request` | 选项、主题或过滤器不对 | 否 |
| `unsupported` | 这个容器或应用没有的传输 | 否 |
| `forbidden` | CONNACK 4（用户名或密码错误）或 5（未授权）；`permissions.network` 里没有 `tcp` | 否 |
| `refused` | CONNACK 1（协议版本）或 2（客户端 id）；被拒绝的订阅（只 reject 那一次调用） | 否 |
| `unavailable` | CONNACK 3（服务器不可用） | 是 |
| `tls_certificate` | broker 的证书校验不通过（`tls: 'verify'`） | 否 |
| `unreachable`、`timeout`、`closed`、`protocol`、`too_large`、`offline`、`tls_handshake` | 网络或 broker 的故障 | 是 |

## 主题、报文、模板

- `mqtt.topic`：`isTopic`、`isFilter`、`matches(filter, topic)`（`+`、`#`；以通配符开头的过滤器匹配不到 `$SYS/…` 主题）、`levels`。
- `mqtt.packet`：`encode(packet)`、`decode(bytes)`、`new Reader({ maxPacket })`（`push(bytes)` 返回一个个完整的报文），供测试和工具使用。
- `mqtt.template`：发现载荷用到的那一部分 Jinja。`compile(source)` → `{ ok, render(variables) }` 或 `{ ok: false, error }`；`payloadVariables(text)` → `{ value, value_json }`。表达式（成员、下标、算术、比较、`and`/`or`/`not`、`in`、`if … else`、`~`、列表和字典），过滤器 `int float round default lower upper capitalize title string trim abs bool tojson from_json is_defined replace length join first last list min max`，函数 `float int bool str round abs min max iif`，测试 `defined undefined none number string boolean mapping iterable`，方法 `get lower upper strip startswith endswith split replace keys values items`，以及语句 `{% set %}` 和 `{% if %}…{% elif %}…{% else %}…{% endif %}`。除此之外的——`{% for %}`、`states()`、`now()`、宏——会让这个模板不被支持。

## Home Assistant 的 MQTT 发现

`new mqtt.Discovery(client, store, options).start()`（或 `attach`）监视 `<prefix>/#`（`prefix` 默认 `homeassistant`）：

- `<prefix>/<component>/[<node_id>/]<object_id>/config` 含一个组件，以及 `<prefix>/device/[<node_id>/]<object_id>/config`，其中有 `components`（每个带 `platform`）、共享选项和 `child_devices`。空载荷会移除；载荷变了就替换该实体，并保留它的 id 和状态。
- 缩写（`stat_t`、`cmd_t`、`dev`、`ids`、`o`、`cmps`，……）在 HA 会展开它们的每一个地方都被展开；某个 `…topic` 开头或结尾的 `~` 是主题基址。
- `device` 生成一个 store 设备（`deviceId` 为 `mqtt:` 加上它的第一个 identifier，否则用它的第一个 connection）；没有设备的实体保持游离。
- `availability_topic` 或 `availability`（`availability_mode` 为 `all`、`any`、`latest`；默认 `online`/`offline`；`value_template`）以及与 broker 的连接，一起设置 `available`。`expire_after` 也一样。
- `json_attributes_topic`（及其模板）填入属性 `mqtt_attributes`。
- 实体 id 是域名加上 `default_entity_id` 或 `object_id`；否则是设备名加上 `name`（`name: null` 时只有设备名）；再否则是 `<node_id>_<object_id>`。名称是 `name`，`name: null` 时用设备名，否则用 object id。设备发现载荷里的 `~` 和共享选项会给到每一个自己没有设置它们的组件。
- `enabled_by_default: false` 的组件会被略去，除非 `includeDisabled`。
- 库看不懂的模板列在属性 `unsupported_templates` 里；失败的状态模板忽略这条消息，失败的命令模板以 `unsupported` reject 这次调用。

| 组件 | |
| --- | --- |
| `switch` | `payload_on/off`、`state_on/off`、optimistic |
| `light` | 模式 `default`（亮度，`color_temp` 用 mired 或开尔文，hs、rgb、rgbw、rgbww、xy、white、effect，`on_command_type` 为 first/last/brightness，色彩模式主题）和 `json`（`supported_color_modes`、亮度比例、颜色、`color_temp`、effect、transition、flash） |
| `sensor` | 数值或文本状态，`unit_of_measurement`、`device_class`、`state_class`、`suggested_display_precision`、`expire_after` |
| `binary_sensor` | `payload_on/off`、`off_delay`、`expire_after` |
| `cover` | 位置与倾角的主题和范围，`state_open/opening/closed/closing/stopped`，`position_open/closed`，`payload_stop`，optimistic |
| `fan` | 百分比（`speed_range_min/max`）、预设、摆动、方向 |
| `climate` | 模式、目标温度（单值与区间）、湿度、风扇、摆风（以及水平方向）、预设、action、当前温度与湿度、`power_command_topic`、单位、精度 |
| `lock` | 上锁、开锁、打开，`code_format`，状态 locked/unlocked/locking/unlocking/jammed/open/opening |
| `button` | `payload_press` |
| `select` | 选项，`select_option`，`select_next`/`select_previous` |
| `number` | `min`、`max`、`step`、`mode`、`payload_reset` |
| `valve` | 开/关/停，`reports_position`，JSON 状态 |

不支持（由 `skippedComponents()` 列为 `[{ topic, component, reason }]`）：灯的模式 `template`，以及组件 `alarm_control_panel`、`camera`、`device_automation`、`device_tracker`、`event`、`humidifier`、`image`、`lawn_mower`、`notify`、`scene`、`siren`、`tag`、`text`、`update`、`vacuum`、`water_heater`。

store 的调用，对它 `owns(entityId)` 的实体，转到 `discovery.call({ entityId, service, data, entity })`；`attach` 会把这件事接上。`devices()` 列出 `[{ source: 'mqtt', deviceId, identifiers, connections, name, manufacturer, model, sw_version, …, entities }]`，供写设备记录使用。

## Tasmota 发现

`new mqtt.Tasmota(client, store, options).start()` 监视 `<prefix>/+/+`（`prefix` 默认 `tasmota/discovery`）：`…/<MAC>/config` 与 `…/<MAC>/sensors`。设备遵循它的完整主题（`ft`、`%prefix%`、`%topic%`、`%hostname%`、`%id%`），在它的 LWT（`tele/…/LWT`）为 `onln` 且客户端已连接时可用，上线时用 `STATUS 11` 和 `STATUS 10` 轮询。

| 实体 | 来自 | 命令 |
| --- | --- | --- |
| 每个继电器一个 `switch`（`rl` 为 1） | `stat/…/RESULT` 中的 `POWER<n>`，`stat/…/POWER<n>`，`tele/…/STATE`，`STATUS11` | `POWER<n>` ON/OFF/TOGGLE |
| `light`（`rl` 为 2，`lt_st` 0–5：开/关、调光、CT、RGB、RGBW、RGBCW；`rl` 为 1 且带 SetOption30） | `POWER<n>`、`Dimmer`、`CT`、`HSBColor`、`Color`、`Scheme` | 由 `Power<n>`、`HsbColor1/2`、`CT`（153–500 mired）、`White`、`Dimmer`、`Scheme` 组成的 `Backlog`，过渡用 `Fade2`/`Speed2` |
| 更多调光（`rl` 为 2 且带 SetOption68） | `Channel<n>` | `Channel<n>` |
| 每个窗帘一个 `cover`（`rl` 为 3，各用两个继电器） | `Shutter<k>` 的 `Position`/`Direction` | `ShutterOpen/Close/Stop/Position<k>` |
| `fan`（`if`：Sonoff iFan） | `FanSpeed` 0–3 | `FanSpeed` |
| 每个开关输入一个 `binary_sensor`（SetOption114 下 `swc` ≠ −1） | `tele/…/SENSOR`、`stat/…/RESULT` 中的 `Switch<n>` | |
| `sn` 的每个值一个 `sensor` | `tele/…/SENSOR`、`STATUS10` | |

传感器的单位遵循 `TempUnit`、`PressureUnit` 和 `SpeedUnit`；已知的量（温度、湿度、气压、功率、电能、电压、电流、照度、CO₂、PM，……）使用 HA 的设备类。按钮（设备触发器）、窗帘倾角和状态传感器（Wi-Fi、运行时间）不会生成。

## 设备记录

`attach(…).devices()` 为两种发现给出同一份列表；小程序为每一项写一条设备记录，`hints` 例如 `{ broker, identifiers, source }`，并按 `deviceId`（`mqtt:<identifier>` 或 `tasmota:<mac>`）再次找到它的实体。
