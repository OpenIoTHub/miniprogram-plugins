# `protocols/zwavejs`

[简体中文](README.zh-CN.md)

A client of [Z-Wave JS Server](https://github.com/zwave-js/zwave-js-server):
its WebSocket API (default port 3000, mDNS `_zwave-js-server._tcp`), the
network it reports, the entities Home Assistant's `zwave_js` integration
(commit `64337aea`) makes of each node, and adding and removing nodes with
S2. The protocol follows zwave-js-server-python 0.75.0, the library HA pins.
No code of either is copied. Requires `net` and `entities`.

The mini program talks to a server the user already runs (Z-Wave JS UI, the
HA add-on, `zwave-js-server` on its own); the Z-Wave stack and the USB stick
stay there.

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

## Protocol

| Step | Messages |
| --- | --- |
| Greeting | the server sends `{ type: 'version', driverVersion, serverVersion, homeId, minSchemaVersion, maxSchemaVersion }` |
| Schema | the client asks for `min(maxSchemaVersion, 52)`; below 52 (or `minSchemaVersion` of the options) or a server minimum above 52: `schema`, no reconnect |
| Start | `initialize` (`schemaVersion`, `additionalUserAgentComponents: { 'oih-zwavejs': '1.0.0' }`), then `start_listening`; its result `state` is `{ driver, controller, nodes }` |
| Commands | `{ command, messageId, …args }` → `{ type: 'result', messageId, success, result }`, or `errorCode` (`zwave_error`: `zwaveErrorCode`, `zwaveErrorMessage`) as `command_failed` |
| Events | `{ type: 'event', event: { source: 'driver' \| 'controller' \| 'node', event, … } }` |

Messages up to 64 MiB are taken (the state of a large network is one
message). Connecting and the state have 10 s, a command 30 s. The
connection tries again 5 s after it drops (`reconnect: 0`: never).

Value ids are `<node>-<command class>-<endpoint>-<property>[-<property key>]`,
as HA's; `node.set_value` sends `{ commandClass, endpoint, property,
propertyKey? }`. Its result status 255, 254 or 1 is a success, anything else
`set_value_failed`. For a node that sleeps the command is sent without
waiting (`{ status: 'queued' }`): the server delivers it when the node wakes
up.

## Members

| Member | |
| --- | --- |
| `connect(options)` | a `Connection` that has started: `link`, `host`, `port` (3000), `path` (`/`), `route`, `timeout`, `commandTimeout`, `schemaVersion`, `minSchemaVersion`, `userAgent`, `reconnect`, `webSocket` (a socket factory, for tests) |
| `Connection` | `start()`, `close()`, `on('state' \| 'ready' \| 'change' \| 'event', fn)`; `state`, `network`, `version`, `schemaVersion`; `command(name, args, { requireSchema, timeout, wait })`, `setValue(nodeId, valueId, value, options)`, `ping`, `refreshValues`, `refreshInfo`, `setName`, `setLocation`, `beginInclusion({ strategy, forceSecurity, dsk, provisioning })`, `stopInclusion`, `beginExclusion({ strategy })`, `stopExclusion`, `grantSecurityClasses`, `validateDskAndEnterPin`, `cancelSecureBootstrapS2`, `removeFailedNode` |
| `Client` | one WebSocket connection: `connect()`, `command()`, `close()`, `on('event' \| 'close', fn)` |
| `bind(connection, store, options)` | a `Bridge`: one store device per node (`zwave-node-<id>`: name, manufacturer, model, firmware, location as room), its entities, availability (node ready and not dead, server connected), calls; `info(entityId)`, `nodeIdOf(deviceId)`, `handle(call)`, `close()` |
| `inclusion(connection)` | an `Inclusion`: `include(options)`, `exclude(options)`, `grant(classes)`, `enterPin(pin)`, `cancel()`, `reset()`, `onChange(fn)`, `state`, `dispose()` |
| `Network`, `Node` | the state and `apply(event)`; `node.find(cc, property, endpoint, key)`, `filter(test)`, `title()`, `status()`, `available()`, `deviceClass(endpoint)` |
| `discover(node)`, `render(info, node)`, `call(info, node, call, setValue)` | the entities of a node, their state, their services |
| `securityClassNames(ids)`, `valueIdOf`, `valueIdDict`, `entityIdOf` | helpers |
| `constants` | `COMMAND_CLASS`, `NODE_STATUS`, `INCLUSION_STRATEGY`, `EXCLUSION_STRATEGY`, `SECURITY_CLASS`, `SET_VALUE_STATUS`, `THERMOSTAT_MODE`, `DOOR_LOCK_MODE`, … |
| `ZwaveError(code, message, extra)` | errors: `bad_request`, `not_connected`, `timeout`, `protocol`, `schema`, `command_failed`, `set_value_failed`, `not_found`, `unsupported`, and those of libs/net |

## Entities

After HA's `discovery.py` and its platforms, with HA's states, attributes,
`supported_features` and services. The entity id is
`<domain>.zwave_<value id with _>`; the controller's own node has none.

| Command class | Entity | Notes |
| --- | --- | --- |
| Multilevel Switch | light; cover (device class Motor Control); fan (Fan Switch); number (generic Thermostat) | 0–99; a light dims, takes `transition` when the device has `transitionDuration`; a fan's 255 is "the last speed" |
| Binary Switch | switch; light when the endpoint has Color Switch without Multilevel Switch | |
| Color Switch | light (with Multilevel Switch, or alone) | hs, rgbw, color temperature from warm and cold white (2700–6500 K) |
| Window Covering | cover | position and tilt per parameter, up/down/stop |
| Thermostat Mode, Setpoint, Operating State, Fan Mode | climate | HA's HVAC modes and presets, the setpoints of each mode, heat-cool with two setpoints, fan modes; setpoints alone make a heat climate |
| Door Lock, Lock | lock | `currentMode` 255 locked, 254 unknown |
| Binary Sensor | binary_sensor | the device class of the sensor type |
| Notification | binary_sensor (states with idle 0); sensor (the rest, enumerated) | HA's device classes per notification type and state (smoke, CO, water, door, motion, tamper, …) |
| Multilevel Sensor | sensor | device class and unit after the sensor type or unit |
| Meter | sensor; button (reset) | energy, power, voltage, current, gas, water with their state classes |
| Battery | sensor; binary_sensor | `level` (device class battery); `isLow` |
| Basic | light when it has a target, else sensor | zwave-js shows Basic values only for devices without a more specific class |

## Adding and removing

`Inclusion` follows HA's `add_node` and `remove_node`. `include()` starts
`controller.begin_inclusion` (`strategy` 0 default, 1 Smart Start, 2
insecure, 3 S0, 4 S2; `forceSecurity` with 0; `dsk` with 4). The server asks
`grant security classes` (`requested.securityClasses`,
`clientSideAuth`): the page shows them (`securityClassNames`) and answers
`grant(subset)`. For S2 Authenticated and Access Control it then asks
`validate dsk and enter pin` with the DSK lacking its first five digits; the
user reads them off the device and the page calls `enterPin('12345')`.
`node added` (with `lowSecurity` when S2 failed) starts `interviewing`;
`interview completed` is `done`. `cancel()` cancels the S2 bootstrapping
(schema 40) or stops the inclusion or exclusion. `exclude()` runs
`controller.begin_exclusion`; `node removed` is `removed`.
`connection.removeFailedNode(id)` removes a dead node without the device.

## Left out

Firmware updates, network healing and rebuilding routes, configuration
parameters (Configuration CC), associations, Smart Start provisioning
lists, QR scanning, multicast and broadcast, node statistics, the Z-Wave
Long Range specifics, scenes (Central Scene) and entry control events
(they reach `connection.on('event')` and the model's `notification`
change, but make no entity), and HA's per-device discovery overrides from
`discovery.py` (a few products get other entities there).
