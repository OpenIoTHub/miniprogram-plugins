# `protocols/zwavejs`

[English](README.md)

[Z-Wave JS Server](https://github.com/zwave-js/zwave-js-server) 的客户端：它的 WebSocket API（默认端口 3000，mDNS `_zwave-js-server._tcp`）、它报告的网络、Home Assistant 的 `zwave_js` 集成（提交 `64337aea`）为每个节点生成的实体，以及用 S2 添加和移除节点。协议对照 zwave-js-server-python 0.75.0，即 HA 锁定的那个库。两边的代码都没有拷贝。依赖 `net` 与 `entities`。

小程序连接的是用户已经在运行的服务器（Z-Wave JS UI、HA 加载项、单独的 `zwave-js-server`）；Z-Wave 协议栈和 USB 棒留在那边。

```js
var link = require('../../utils/link.js').of(oih.context);
var entities = require('../../utils/libs/entities/index.js');
var zwavejs = require('../../utils/libs/protocols/zwavejs/index.js');

var store = entities.createStore({ optimistic: true });
var connection = zwavejs.connect({ link: link, host: '192.168.1.20', port: 3000 });
connection.on('state', function (event) { /* connecting, ready, waiting, closed + error */ });
var bridge = zwavejs.bind(connection, store);   // devices and entities in the store; calls → node.set_value

var flow = zwavejs.inclusion(connection);
flow.onChange(function (state) { /* state.phase: including, grant, dsk, interviewing, done, … */ });
flow.include({});                                // the default strategy: S2 when the device has it
// phase 'grant': flow.grant([0, 1, 7]); phase 'dsk': flow.enterPin('12345'); flow.cancel()
```

## 协议

| 步骤 | 消息 |
| --- | --- |
| 问候 | 服务器发送 `{ type: 'version', driverVersion, serverVersion, homeId, minSchemaVersion, maxSchemaVersion }` |
| Schema | 客户端请求 `min(maxSchemaVersion, 52)`；低于 52（或选项里的 `minSchemaVersion`），或者服务器的最低版本高于 52：`schema`，不再重连 |
| 开始 | `initialize`（`schemaVersion`，`additionalUserAgentComponents: { 'oih-zwavejs': '1.0.0' }`），然后 `start_listening`；其结果 `state` 为 `{ driver, controller, nodes }` |
| 命令 | `{ command, messageId, …args }` → `{ type: 'result', messageId, success, result }`，或者把 `errorCode`（`zwave_error`：`zwaveErrorCode`、`zwaveErrorMessage`）当作 `command_failed` |
| 事件 | `{ type: 'event', event: { source: 'driver' \| 'controller' \| 'node', event, … } }` |

不超过 64 MiB 的消息会被收下（大型网络的 state 就是一条消息）。连接和 state 限时 10 秒，一条命令 30 秒。连接断开 5 秒后再试（`reconnect: 0`：从不重连）。

值 id 是 `<node>-<command class>-<endpoint>-<property>[-<property key>]`，与 HA 相同；`node.set_value` 发送 `{ commandClass, endpoint, property, propertyKey? }`。结果状态 255、254 或 1 为成功，其余都是 `set_value_failed`。对休眠的节点，命令发出后不等待（`{ status: 'queued' }`）：节点醒来时由服务器送达。

## 成员

| 成员 | |
| --- | --- |
| `connect(options)` | 一个已经启动的 `Connection`：`link`、`host`、`port`（3000）、`path`（`/`）、`route`、`timeout`、`commandTimeout`、`schemaVersion`、`minSchemaVersion`、`userAgent`、`reconnect`、`webSocket`（套接字工厂，供测试用） |
| `Connection` | `start()`、`close()`、`on('state' \| 'ready' \| 'change' \| 'event', fn)`；`state`、`network`、`version`、`schemaVersion`；`command(name, args, { requireSchema, timeout, wait })`、`setValue(nodeId, valueId, value, options)`、`ping`、`refreshValues`、`refreshInfo`、`setName`、`setLocation`、`beginInclusion({ strategy, forceSecurity, dsk, provisioning })`、`stopInclusion`、`beginExclusion({ strategy })`、`stopExclusion`、`grantSecurityClasses`、`validateDskAndEnterPin`、`cancelSecureBootstrapS2`、`removeFailedNode` |
| `Client` | 一条 WebSocket 连接：`connect()`、`command()`、`close()`、`on('event' \| 'close', fn)` |
| `bind(connection, store, options)` | 一个 `Bridge`：每个节点一个 store 设备（`zwave-node-<id>`：名称、制造商、型号、固件，位置作为房间）、它的实体、可用性（节点已就绪且未死亡，服务器已连接）、调用；`info(entityId)`、`nodeIdOf(deviceId)`、`handle(call)`、`close()` |
| `inclusion(connection)` | 一个 `Inclusion`：`include(options)`、`exclude(options)`、`grant(classes)`、`enterPin(pin)`、`cancel()`、`reset()`、`onChange(fn)`、`state`、`dispose()` |
| `Network`、`Node` | 状态与 `apply(event)`；`node.find(cc, property, endpoint, key)`、`filter(test)`、`title()`、`status()`、`available()`、`deviceClass(endpoint)` |
| `discover(node)`、`render(info, node)`、`call(info, node, call, setValue)` | 一个节点的实体、它们的状态、它们的服务 |
| `securityClassNames(ids)`、`valueIdOf`、`valueIdDict`、`entityIdOf` | 辅助函数 |
| `constants` | `COMMAND_CLASS`、`NODE_STATUS`、`INCLUSION_STRATEGY`、`EXCLUSION_STRATEGY`、`SECURITY_CLASS`、`SET_VALUE_STATUS`、`THERMOSTAT_MODE`、`DOOR_LOCK_MODE`、…… |
| `ZwaveError(code, message, extra)` | 错误：`bad_request`、`not_connected`、`timeout`、`protocol`、`schema`、`command_failed`、`set_value_failed`、`not_found`、`unsupported`，以及 libs/net 的那些 |

## 实体

对照 HA 的 `discovery.py` 及其平台，使用 HA 的状态、属性、`supported_features` 和服务。实体 id 是 `<domain>.zwave_<value id with _>`（value id 里改用 `_`）；控制器自己的节点没有实体。

| 命令类 | 实体 | 说明 |
| --- | --- | --- |
| Multilevel Switch | 灯；窗帘（设备类 Motor Control）；风扇（Fan Switch）；数字（通用 Thermostat） | 0–99；灯可以调光，设备有 `transitionDuration` 时接受 `transition`；风扇的 255 是“上一次的速度” |
| Binary Switch | 开关；端点有 Color Switch 而没有 Multilevel Switch 时是灯 | |
| Color Switch | 灯（与 Multilevel Switch 一起，或单独） | hs、rgbw，由暖白与冷白得到的色温（2700–6500 K） |
| Window Covering | 窗帘 | 按参数的位置与倾角，上/下/停 |
| Thermostat Mode、Setpoint、Operating State、Fan Mode | climate | HA 的 HVAC 模式与预设、每种模式的设定点、带两个设定点的 heat-cool、风扇模式；只有设定点时做成一个制热 climate |
| Door Lock、Lock | 锁 | `currentMode` 255 为已锁，254 为未知 |
| Binary Sensor | binary_sensor | 该传感器类型的设备类 |
| Notification | binary_sensor（空闲值为 0 的状态）；sensor（其余，枚举） | 按通知类型与状态采用 HA 的设备类（烟、一氧化碳、水、门、移动、防拆，……） |
| Multilevel Sensor | sensor | 设备类和单位按传感器类型或单位确定 |
| Meter | sensor；button（重置） | 电能、功率、电压、电流、燃气、水，各带自己的状态类 |
| Battery | sensor；binary_sensor | `level`（设备类 battery）；`isLow` |
| Basic | 有目标值时是灯，否则是 sensor | zwave-js 只对没有更具体命令类的设备显示 Basic 值 |

## 添加与移除

`Inclusion` 对照 HA 的 `add_node` 与 `remove_node`。`include()` 启动 `controller.begin_inclusion`（`strategy` 0 为默认、1 Smart Start、2 insecure、3 S0、4 S2；`forceSecurity` 配合 0；`dsk` 配合 4）。服务器询问 `grant security classes`（`requested.securityClasses`、`clientSideAuth`）：页面把它们显示出来（`securityClassNames`），并以 `grant(subset)` 回答。对 S2 Authenticated 与 Access Control，接着询问 `validate dsk and enter pin`，此时 DSK 缺少前五位；用户从设备上读出这五位，页面调用 `enterPin('12345')`。`node added`（S2 失败时带 `lowSecurity`）进入 `interviewing`；`interview completed` 即为 `done`。`cancel()` 取消 S2 引导（schema 40），或停止添加或移除。`exclude()` 执行 `controller.begin_exclusion`；`node removed` 即为 `removed`。`connection.removeFailedNode(id)` 在没有设备在场时移除一个死亡节点。

## 未包含

固件更新、网络修复与重建路由、配置参数（Configuration CC）、关联、Smart Start 预配列表、二维码扫描、多播与广播、节点统计、Z-Wave Long Range 的特有内容、场景（Central Scene）与门禁控制事件（它们会到达 `connection.on('event')` 以及模型的 `notification` 变化，但不生成实体），以及 HA 在 `discovery.py` 里按设备覆盖的发现（少数产品在那里得到别的实体）。
