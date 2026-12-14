# `protocols/upnp`

[English](README.md)

小程序用的 UPnP 与 DLNA：设备描述、SOAP 动作、DIDL-Lite、经 link 的 SSDP 搜索、GENA 辅助函数，以及媒体渲染器与媒体服务器的用法，与 Home Assistant 的 `dlna_dmr` 和 `dlna_dms` 所用的一致（async-upnp-client 0.49.1，Home Assistant `64337aea`）。依赖 `net` 与 `bytes`。ES5，没有 Node 模块。

```
node tools/lib/libs.mjs add plugins/<id> protocols/upnp      # also copies net and bytes
```

```js
var oih = require('../../utils/oih.js');
var link = require('../../utils/link.js').of(oih.context);
var net = require('../../utils/libs/net/index.js');
var upnp = require('../../utils/libs/protocols/upnp/index.js');

var client = net.create(link);
var opened = upnp.fromLaunch(client, oih.context);          // { device, found }
opened.device.load().then(function (device) {
  var renderer = new upnp.Renderer(device);
  return renderer.prepare().then(function () { return renderer.poll(); });
});
```

## 连到设备

应用用自己的 SSDP 搜索找到设备（STANDARD.md 4.1），并在 `endpoint.txt` 里交出 `ha.host`、`ha.port`、`ha.location`、`ha.udn` 以及其他 `ha.*` 成员。描述里的 URL 写的是设备的真实地址，而小程序连接的是 `endpoint.host` 与 `endpoint.port`（网关后面是 `127.0.0.1` 上的隧道，手机自己的网络上也是如此）。`context.fromContext(oih.context)` 返回 `{ host, port, location, udn, deviceType, friendlyName, …, reach }`；`reach(host, port)` 把设备的地址（以及 `oih.context.ports` 的每一个端口）映射到应用使它可达的地方，其他地址保持原样：`net` 为 `auto` 时它们走 link 的 `tcp` 通道，没有 link 时由容器直接连接。请求在 `Host` 里带设备自己的地址。

`context.descriptionUrl(found, fallbackPath)` 是 `ha.location` 在设备地址上的路径（应用也是从那里读取的）。`upnp.fromLaunch(client, context, { fallbackPath, reach, timeout })` 把这两者合在一起。

## `Device` 与 `Service`

| | |
| --- | --- |
| `new Device({ client, location, reach, timeout })` | `client` 是 `net.create(link)`；`location` 是描述的 URL（只用 `serviceAt` 时也可以是 `base`，即设备的 `http://host:port/`）。 |
| `load()` | 取回并读取描述。resolve 为这台设备。 |
| `info()` | 根设备：`deviceType`、`friendlyName`、`manufacturer`、`manufacturerURL`、`modelName`、`modelNumber`、`modelDescription`、`serialNumber`、`UDN`（`udn`）、`presentationURL`、`icons`、`services`、`devices`。 |
| `findDevice(type)`、`service(type)` | 树里该类型的设备或服务，没有则为 null。带版本的类型也匹配更高的版本。 |
| `serviceAt(type, controlURL, { SCPDURL, eventSubURL })` | 一个不靠描述就已知的服务。 |
| `http({ url, method, headers, body, timeout })`、`fetch(url)` | 经 `reach` 的原始请求。 |
| `service.call(action, args)` | resolve 为字符串形式的输出参数。SCPD 已加载时，参数按 SCPD 的顺序放入。布尔值以 `1`/`0` 发送。 |
| `service.scpd()`、`loadScpd()` | SCPD `{ actions, variables }`；`loadScpd` resolve 为 null，而不是失败。 |
| `service.hasAction(name)`、`variable(name)` | `true`/`false`，SCPD 读到之前为 `null`；变量有 `dataType`、`allowed`、`range`。 |

错误是 `OihError`：`upnp_<code>`（UPnP 故障，带 `upnpCode` 与 `description`；`soap.ERRORS` 列出常见代码）、`soap_fault`、`http_<status>`、`protocol`（不是 SOAP，不是一份描述）、`xml`、`unsupported`（https），以及 `net` 的代码（`unreachable`、`timeout`，……）。

## 事件：用轮询代替 GENA

GENA 的订阅者把一个回调 URL 交给设备，并在这个 URL 上接收 `NOTIFY` 请求。小程序不能在端口上监听，宿主也还没有提供回调，所以这些用法改为轮询。`new Poller(task, { interval, errorInterval, onError, onRecover })` 用 `start()`、`now()`、`stop()` 一次只跑一个 `task()`。`gena.subscribe(service, callbackUrl, seconds)`、`renew`、`unsubscribe`、`parsePropertySet(body)` 和 `parseLastChange(text)`（`{ "<InstanceID>": { variable: value | { "<channel>": value } } }`）已经备好，供能投递通知的宿主使用。

## SSDP

`ssdp.search(link, { st, timeout, mx, hosts, multicast })` 经 link 的 `datagram` 通道（需要声明它）发送 `M-SEARCH`：网关的 `datagram` 能力有 `multicast` 时发往 `239.255.255.250:1900`，并向 `hosts` 单播。`timeout` 毫秒后 resolve 为 `[{ address, port, st, usn, location, server, maxAge, headers }]`。`searchRequest`、`parseMessage` 和 `maxAge` 是这套编解码。

## DIDL-Lite

`didl.parse(text)` → `[{ kind, id, parentId, title, upnpClass, artist, album, albumArtUri, childCount, resources: [{ uri, protocolInfo, mimeType, duration, size }], uri, duration, resMD, … }]`。`didl.build({ uri, title, mimeType, upnpClass, artist, album, albumArtUri, duration })` 写出一条项目的元数据，供 `SetAVTransportURI` 使用。`parseDuration`、`formatDuration`（`H:MM:SS`）、`mimeOf(url)`、`classOf(mime)`。

## 渲染器（`dmr.js`）

在已加载、带 AVTransport 和/或 RenderingControl 的设备上 `new Renderer(device)`。`prepare()` 读取各 SCPD（音量范围、播放模式、seek 模式）和预设。`poll()` resolve 为 `{ transportState, playMode, actions, volume, muted, title, artist, album, albumArtUri, duration, position, uri }`，设备不在时 reject。`entity(snapshot)` 是一个 `media_player` 的 `{ state, attributes }`，`supported_features` 的判定与 `dlna_dmr` 相同。命令：`play`、`pause`、`stop`、`next`、`previous`、`seek(seconds)`、`setVolume(0–1)`、`setMute(bool)`、`selectPreset(name)`、`setShuffle(bool)`、`setRepeat('off'|'one'|'all')`（播放模式按 `dlna_dmr` 的顺序选取）、`playMedia(url, { title, mimeType, metadata, autoplay })`、`sinkProtocols()`。`handle(call)` 执行 `libs/entities` 的一次调用。

## 媒体服务器（`dms.js`）

`new MediaServer(device)`；`prepare()`；`browse(objectId, { start, count, sort })` → `{ items, returned, total, updateId }`（根是 `0`）；`metadata(objectId)`；`search(containerId, criteria)`，配合 `dms.titleContains(text)`。

## 限制

- 没有 GENA 通知（见上）；没有 HTTPS（UPnP 设备提供的是明文 HTTP）。
- XML 读取器不做验证，只展开预定义实体和字符引用。
- 描述和回答限制为 4 MiB，XML 文档限制为 8 MiB、64 层。
