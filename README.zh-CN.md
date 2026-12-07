# OpenIoTHub 小程序插件

[English](README.md)

小程序是任何人都可以为[云亿连（OpenIoTHub）](https://github.com/OpenIoTHub)应用编写的插件，用来控制一台设备或一个服务。它是一个标准的微信风格小程序（`app.json`，WXML、WXSS、JavaScript 页面），再加一个说明它打开什么的 `oih.plugin.json`。小程序用 [Dimina（星河）](https://github.com/didi/dimina)编译器编译，应用在 Dimina 容器里运行它：Android 和 iOS 上是原生容器，macOS、Windows、Linux 上是 Dimina Desktop 运行时。应用把被打开的设备交给小程序——地址、端口、TXT 记录——小程序用标准 `wx` API 经 HTTP、WebSocket、TCP、UDP 与它通信；设备在远程网络里、在 OpenIoTHub 网关后面时同样可用。

小程序也可以把同一台设备交给应用里的 AI。`oih.plugin.json` 的可选成员 `mcp`（标准 3.4 节）列出工具，`mcp/server.js` 实现它们。应用按匹配到的设备启动这份服务，不必打开页面。

本仓库包含：

- **插件标准**：[docs/STANDARD.md](docs/STANDARD.md)、[`schema/`](schema) 里的 JSON Schema、[`tests/fixtures/`](tests/fixtures) 里的一致性用例；
- 小程序复制进自己包里使用的**辅助库**：[`sdk/oih.js`](sdk/oih.js) 及其类型 [`sdk/oih.d.ts`](sdk/oih.d.ts)，说明见 [docs/API.md](docs/API.md)；
- 编写、编译、校验、打包小程序的**工具**：[`tools/`](tools)；
- **小程序本身**：[`plugins/`](plugins) 下每个目录都是经 Pull Request 提交、审核通过的，并发布在应用读取的目录里。

文档正文是英文的（与 Schema、工具的输出一致）；本页是中文概览。

## 插件怎样对应到设备

应用里有原生插件（Dart 编写，随应用发布）和小程序插件（本仓库）。两种插件用同一套规则对应到设备，共三种方式：

1. **mDNS 类型**——服务类型直接映射到插件，用于兼容已经在广播自己类型的第三方设备；
2. **TXT 内容**——本应用约定的方式：设备统一广播 `_iotdevice._tcp`，在 TXT 记录里说明自己是什么；`model=<插件 id>` 就由那个插件打开；
3. **用户主动选择**——手动添加的端口映射，由用户在"打开方式"里选插件。

自动匹配时 TXT 优先于 mDNS 类型，原生插件优先于小程序，每个型号、每个 mDNS 类型只有一个归属。细则见[标准第 2 节](docs/STANDARD.md#2-the-three-ways-a-plugin-is-used)。

## 写一个小程序

需要 Node.js 22.22.3 或更高版本（Dimina 编译器的要求）；要看到小程序运行，还需要 Dimina Desktop 运行时 1.9.2（获取方式见 [DEVELOPING.md](docs/DEVELOPING.md#3-run-it-on-your-computer)）。

```bash
npm install
npm run new -- io.github.yourname.devices.lamp --author "你的名字"
export DIMINA_RUNTIME="/path/to/Dimina Desktop"
npm run dev -- plugins/io.github.yourname.devices.lamp --device 192.168.1.20:80
```

完整步骤见 [docs/DEVELOPING.md](docs/DEVELOPING.md)；手头没有设备也能开始（`--demo` 自带一台模拟设备）。做好之后提交 Pull Request，要求见 [CONTRIBUTING.md](CONTRIBUTING.md)。

| 命令 | 作用 |
| --- | --- |
| `npm run new -- <id> --author <名字>` | 从模板新建一个小程序 |
| `npm run dev -- <目录> --device <主机:端口>` | 编译后在 Dimina Desktop 里对着一台设备运行它（带上应用会给的启动上下文），改动后自动重新构建 |
| `npm run demo-device` | 一台用来开发的模拟设备 |
| `npm run validate [-- <目录>…]` | 按标准和提交规则校验，并编译 |
| `npm run pack -- <目录>` | 打成应用可以"从文件安装"的 Dimina 包（zip） |
| `npm run build` | 构建目录（`dist/`：`index.json`、包、图标） |
| `npm run serve` | 在本机发布构建好的目录，供应用指向它 |
| `npm test` | 工具、辅助库、模拟设备的测试 |

## 目录与应用

`npm run build` 把 `plugins/` 构建成目录：`index.json`（`indexVersion` 2，含全部声明）加上每个小程序的 Dimina 包（zip）与图标。[发布流程](.github/workflows/publish.yml)在每次推送到 `main` 时构建并提交到 `dist` 分支；已发布的包不会被改动，只会增加。

应用从该分支的几个地址读取 `index.json`（先 jsDelivr 镜像，最后 GitHub）。地址可以更换：构建应用时用 `--dart-define=OIH_MINIPROGRAM_CATALOG=<地址>[,<地址>…]`，或在应用里「我的 → 小程序 → 目录地址」。任何能发布 `npm run build` 输出的静态文件服务都可以当目录。

## 本仓库的位置

这里就是 `github.com/OpenIoTHub/miniprogram-plugins`。新的小程序以 Pull Request 提交到这里（见 [CONTRIBUTING.md](CONTRIBUTING.md)）；每次推送到 `main` 都会重新构建 `dist` 分支上的目录，应用读的就是它。

应用所在的 OIH 工作区把本仓库作为子模块检出在 `client/miniprogram-plugins`，与应用 `client/openiothub_app` 相邻。本仓库不依赖那个工作区里的其它内容；`tests/sync.test.mjs`（保证应用里那几份标准的副本与本仓库一致）在旁边没有应用时自动跳过。

## 许可证

标准、辅助库、工具与示例采用 [MIT 许可证](LICENSE)。`plugins/` 下的每个小程序采用它自己的 `oih.plugin.json` 里写明的许可证。
