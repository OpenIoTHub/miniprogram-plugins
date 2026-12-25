# libs/crypto

[English](README.md)

小程序用的纯 JavaScript 加解密库，版本 1.1.0（见 `lib.json`）。CommonJS、ES5 语法，不依赖 Node 内置模块与 `Buffer`，不写 BigInt 字面量，能在 Dimina 的各个 JS 运行时里跑（iOS 的 JavaScriptCore、Android 的 QuickJS 一类、桌面运行时）。

| 文件 | 内容 |
| --- | --- |
| `index.js` | 汇总下面所有模块 |
| `util.js` | 字节工具、`CryptoError` |
| `random.js` | 随机数 |
| `hash.js` | MD5、SHA-1、SHA-256、SHA-512、HMAC、HKDF、PBKDF2 |
| `aes.js` | AES-128/192/256：ECB、CBC、CTR、GCM、CCM |
| `chacha.js` | ChaCha20、Poly1305、ChaCha20-Poly1305（RFC 8439） |
| `curve25519.js` | X25519、Ed25519 |
| `bignum.js` | SRP 用的模运算（BigInt 或分段数组） |
| `srp.js` | SRP-6a 客户端（HomeKit 参数） |
| `noise.js` | Noise 握手与传输（ESPHome 用 `Noise_NNpsk0_25519_ChaChaPoly_SHA256`） |

## 使用

按仓库的库约定（`docs/ha-migration/README.zh-CN.md` 5.2），把整个目录原样拷到小程序的 `utils/libs/crypto/`，按相对路径 `require`：

```js
var crypto = require('../../utils/libs/crypto/index.js');
```

只用到一部分时可以直接 `require` 单个模块（例如 `hash.js`、`aes.js`），编译器只打包用到的文件。模块之间的依赖：`hash.js`、`aes.js`、`chacha.js` 只依赖 `util.js`；`random.js` 依赖 `chacha.js` 与 `hash.js`；`curve25519.js` 依赖 `hash.js` 与 `random.js`；`srp.js` 依赖 `bignum.js`；`noise.js` 依赖 `aes.js`、`chacha.js`、`curve25519.js`。

## 约定

- 字节串参数接受 `Uint8Array`，也接受 `ArrayBuffer`、任意 `ArrayBuffer` 视图、字节值数组和字符串（按 UTF-8 编码）。返回值都是新的 `Uint8Array`。
- 出错时抛 `CryptoError`（`error.name === 'CryptoError'`），`error.code` 取值：

| `code` | 含义 |
| --- | --- |
| `bad_input` | 参数类型或取值不对 |
| `bad_length` | 长度不对（密钥、nonce、IV、输出长度等） |
| `bad_key` | 密钥格式不对（例如 PSK 不是 32 字节） |
| `bad_public_key` | 对方公钥不可用（X25519 低阶点、SRP 的 B 为 0 等） |
| `bad_padding` | PKCS#7 填充错误 |
| `bad_state` | 调用顺序错误（哈希已结束、握手轮次不对、握手已失败） |
| `bad_message` | Noise 握手消息太短 |
| `auth` | Noise 握手消息认证失败（ESPHome：加密密钥不对） |
| `no_random` | 没有可用的随机数来源 |
| `unsupported` | 不支持的选项（例如运行时没有 BigInt 却指定了 `engine: 'bigint'`） |

- AEAD（GCM、CCM、ChaCha20-Poly1305）与 Noise 传输解密在认证失败时**返回 `null`**，不抛异常；调用方必须检查。

## API

### 随机数 `crypto.random`

来源按顺序：`wx.getRandomValues`（容器的平台随机数），然后 `crypto.getRandomValues`（Web Crypto），最后是应用经 link 给的安全随机数（`GET /v1/random`，见 `docs/STANDARD.md` 4.4）；都没有时抛 `no_random`，不会退到 `Math.random`。

`wx.getRandomValues` 与 link 都只能异步应答，所以它们的字节用作 ChaCha20 生成器的种子；生成器每次输出后换钥（fast key erasure），并在后台再取种子混入（从 link 取时最多每秒一次）。

目前各平台的 Dimina 容器都没有 `wx.getRandomValues`，JavaScriptCore / QuickJS 也没有 Web Crypto，所以真机上的来源是 link。小程序只要建过 link（`require('./link.js').of(oih.context)`，`sdk/link.js` 会把自己的 `random` 登记在全局名 `__oihLinkRandom` 下），`random.ready()` 就能自己找到它；也可以显式传入：`random.ready(link)` 或 `random.useLink(link)`。应用太旧没有 link 时仍然抛 `no_random`。

```js
var oih = require('../../utils/oih.js');
var link = require('../../utils/link.js').of(oih.context);
var crypto = require('../../utils/libs/crypto/index.js');
await crypto.random.ready(link);   // 之后 bytes()、x25519.keyPair()、SRP、Noise 都能同步取随机数
```

| 调用 | 说明 |
| --- | --- |
| `random.ready(link?)` | Promise；能同步取随机数时 resolve，没有来源时 reject。**需要随机数的功能（生成密钥对、SRP、Noise 握手）之前先等它一次**。给了 `link` 时先 `useLink(link)` |
| `random.bytes(n)` | 同步返回 n 个随机字节；来源还没准备好时抛 `no_random` |
| `random.bytesAsync(n)` | Promise；直接向来源取 n 个字节（平台失败时依次退到 Web Crypto、link） |
| `random.setSource(fn)` | 用 `fn(n) → Uint8Array` 替换来源（必须是密码学安全的）；传 `null` 恢复 |
| `random.useLink(link)` | 平台没有随机数时用这个 link：`link.js` 的 `of()` 返回的对象（用它的 `random(n)`），或 `fn(n) → Promise<Uint8Array>`；`null` 恢复为 `link.js` 登记的那个。`link.available` 为 false 时抛 `no_random` |
| `crypto.randomBytes(n)` | 同 `random.bytes(n)` |

版本：1.1.0 新增 link 来源与 `useLink`，`ready()` 接受可选的 `link`；1.0.0 的调用不变。

### 字节工具 `crypto.bytes`

`fromHex(text)`（忽略空白）、`toHex(bytes)`、`fromBase64(text)`（标准与 URL 安全两种字母表，跳过非字母表字符，遇 `=` 停止，与 Python 的 `a2b_base64` 一样宽松）、`toBase64(bytes)`、`fromText(string)`（UTF-8）、`toText(bytes)`、`concat(a, b, …)` 或 `concat([a, b, …])`、`equal(a, b)`（时间只取决于长度）、`wipe(bytes)`。

### 哈希 `crypto.md5`、`sha1`、`sha256`、`sha512`

```js
crypto.sha256(data)                                   // Uint8Array(32)
crypto.sha512.create().update(a).update(b).digest()   // 增量；对象可 clone()
crypto.sha256.blockSize, .outputSize, .algorithm      // 64, 32, 'sha256'
```

凡是接受 `hash` 参数的地方，都可以传上面的函数，也可以传名字：`'md5'`、`'sha1'`、`'sha256'`、`'SHA-512'` 等。

| 调用 | 说明 |
| --- | --- |
| `hmac(hash, key, data)` | HMAC（RFC 2104）；`hmac.create(hash, key)` 返回可 `update()`/`digest()`/`clone()` 的对象 |
| `hkdf(hash, ikm, salt, info, length)` | HKDF（RFC 5869）；`salt` 为空时用全零。也有 `hkdf.extract(hash, salt, ikm)`、`hkdf.expand(hash, prk, info, length)` |
| `pbkdf2(hash, password, salt, iterations, length)` | PBKDF2（RFC 8018） |

HomeKit 的密钥派生例子：`crypto.hkdf('sha512', srpK, 'Pair-Setup-Encrypt-Salt', 'Pair-Setup-Encrypt-Info', 32)`。

### AES `crypto.aes`

`key` 是 16、24 或 32 字节，也可以传 `aes.create(key)` 的结果以免重复扩展密钥。

| 调用 | 说明 |
| --- | --- |
| `aes.create(key)` | 扩展后的密钥：`encryptBlock(in, inOff, out, outOff)`、`decryptBlock(…)` |
| `aes.ecb.encrypt(key, data, options)` / `decrypt` | 默认 PKCS#7 填充；`{padding: false}` 时数据必须是 16 的整数倍（需要零填充的协议自己补零） |
| `aes.cbc.encrypt(key, iv, data, options)` / `decrypt` | 同上，`iv` 16 字节 |
| `aes.ctr(key, counterBlock, data)` | 16 字节初始计数块按 128 位大端整数递增；加密解密相同 |
| `aes.gcm.encrypt(key, iv, plaintext, aad, tagLength)` | 返回密文‖标签；`tagLength` 4–16，默认 16；`iv` 任意非零长度（12 字节最快） |
| `aes.gcm.decrypt(key, iv, sealed, aad, tagLength)` | 输入密文‖标签；认证失败返回 `null` |
| `aes.ccm.encrypt(key, nonce, plaintext, aad, tagLength)` / `decrypt` | nonce 7–13 字节，`tagLength` 4–16 的偶数，默认 16；格式同 GCM |

ECB/CBC 解密时填充错误抛 `bad_padding`。

### ChaCha20 与 Poly1305

| 调用 | 说明 |
| --- | --- |
| `chacha20(key, nonce, data, counter)` | 与密钥流异或；`key` 32 字节，`nonce` 12 字节（8 字节时前面补 4 个零字节，与原始 ChaCha20 在计数器小于 2^32 时相同），`counter` 默认 0 |
| `poly1305(oneTimeKey, message)` | 16 字节标签 |
| `chacha20poly1305.encrypt(key, nonce, plaintext, aad)` | RFC 8439 AEAD，返回密文‖16 字节标签 |
| `chacha20poly1305.decrypt(key, nonce, sealed, aad)` | 认证失败返回 `null` |

HomeKit 的 nonce 是 4 个零字节加 8 字节，例如 `'PS-Msg05'`；可以直接传 8 字节的 `crypto.bytes.fromText('PS-Msg05')`。

### X25519 与 Ed25519

| 调用 | 说明 |
| --- | --- |
| `x25519.keyPair(secret?)` | `{secretKey, publicKey}`；不给 `secret` 时随机生成 |
| `x25519.publicKey(secret)` | 32 字节公钥 |
| `x25519.sharedKey(secret, peerPublic)` | 共享密钥；结果全零（对方是低阶点）时抛 `bad_public_key` |
| `x25519.scalarMult(scalar, u)` | RFC 7748 的 X25519 函数本身，不做检查 |
| `ed25519.keyPair(seed?)` | `{secretKey, publicKey}`，`secretKey` 是 32 字节种子（与 aiohomekit / `cryptography` 的私钥字节相同） |
| `ed25519.publicKey(seed)` | 32 字节公钥 |
| `ed25519.sign(seed, message)` | 64 字节签名；也接受 64 字节的“种子‖公钥”，但公钥总是从种子重新算 |
| `ed25519.verify(publicKey, message, signature)` | 布尔值；S 不小于群阶的签名也判为无效（RFC 8032） |

### SRP-6a 客户端 `crypto.srp`

默认参数就是 HomeKit 的：RFC 5054 附录 A 的 3072 位群（即 RFC 3526 第 15 组的素数）、g = 5、SHA-512、用户名 `Pair-Setup`。字节布局对照 aiohomekit（`aiohomekit/crypto/srp.py`）：

```
k  = H(N | PAD(g))           u  = H(PAD(A) | PAD(B))
x  = H(salt | H(I ":" P))    S  = (B - k·g^x)^(a + u·x) mod N
K  = H(PAD(S))               M1 = H((H(N) xor H(g)) | H(I) | salt | PAD(A) | PAD(B) | K)
M2 = H(PAD(A) | M1 | K)
```

PAD 是补零到 N 的长度（384 字节）；不足 16 字节的盐左侧补零到 16 字节。随机的私有值 a 是 32 字节，A 或 S 以零字节开头时重新抽取，这样按“不补零”算的配件也能对上。

```js
var client = crypto.srp.client({
  password: '031-45-154',    // HomeKit 设置码，带横线
  salt: tlv.salt,            // pair-setup M2 里的盐
  B: tlv.publicKey,          // pair-setup M2 里的 B（可以缺前导零）
});
// M3 发送 client.A（384 字节）与 client.M1（64 字节）
if (!client.verify(tlv.proof)) { /* M4 的 M2 不对：设置码错误 */ }
var sessionKey = client.K;   // 64 字节，再用 HKDF-SHA-512 派生
```

`srp.client(options)` 的其余选项：`username`、`group: {N, g}`（`g` 可以是数）、`hash`、`a`（只给测试用）、`engine`（`'bigint'` 或 `'limbs'`，强制使用某种运算实现，测试与测速用）。返回 `{A, M1, K, premasterSecret, verify(M2)}`。`srp.GROUP_3072` 是 `{N, g}`。B 为 0、等于 N 的倍数或比 N 长时抛 `bad_public_key`。

### Noise `crypto.noise`

实现 Noise 协议框架第 34 版的 NN、NNpsk0、NNpsk2、XX 四种模式，DH 固定 25519，加密 ChaChaPoly 或 AESGCM，哈希 SHA256 或 SHA512。

ESPHome 原生 API（对照 aioesphomeapi 的 `_frame_helper/noise.py`）：

```js
var hs = crypto.noise.esphome(apiEncryptionKey);   // base64 的 32 字节密钥
// 1. 发送 ClientHello 帧 01 00 00，再发送握手帧：01 长度高 长度低 00 ‖ hs.writeMessage()
// 2. 收到 ServerHello 帧（首字节 0x01 为所选协议，之后是以 0 结尾的名称、MAC）
// 3. 收到握手帧：首字节非 0 时其余是错误说明；为 0 时 hs.readMessage(帧[1:])
//    密钥不对时 readMessage 抛 code 为 'auth' 的 CryptoError
var session = hs.split();                          // {send, receive}
var sealed = session.send.encrypt(typeLenPayload); // 类型 2 字节 ‖ 长度 2 字节 ‖ 数据，AD 为空
var plain = session.receive.decrypt(frameBody);    // 认证失败返回 null
```

| 调用 | 说明 |
| --- | --- |
| `noise.handshake(options)` | 通用握手；选项：`pattern`（默认 `'NNpsk0'`）、`initiator`（默认 `true`）、`prologue`、`psk`（32 字节或其 base64）、`staticKey`（XX 用）、`ephemeral`（只给测试用）、`cipher`、`hash` |
| `noise.esphome(psk)` | ESPHome 的发起方：NNpsk0、prologue `"NoiseAPIInit\0\0"` |
| `hs.writeMessage(payload?)` | 下一条握手消息 |
| `hs.readMessage(message)` | 读对方的握手消息，返回其中的 payload；认证失败抛 `auth`，太短抛 `bad_message`，之后握手不能继续 |
| `hs.finished`、`hs.handshakeHash`、`hs.protocolName`、`hs.remoteStaticKey()` | 状态 |
| `hs.split()` | 握手结束后返回 `{send, receive}`，每次返回同一对，避免 nonce 重用 |
| `cipherState.encrypt(plaintext, ad?)` / `decrypt(ciphertext, ad?)` | 传输加解密；`decrypt` 认证失败返回 `null` 且 nonce 不前进；`nonce` 属性是已用的计数 |
| `noise.decodePsk(text)` | base64 → 32 字节，长度不对时抛 `bad_key` |
| `noise.ESPHOME_PROLOGUE` | `"NoiseAPIInit\0\0"` 的字节 |

### 模运算 `crypto.bignum`

SRP 内部使用，也导出给需要模幂的协议：`bignum.hasBigInt`；`bignum.modulus(N, engine?)` 返回带 `fromBytes`、`toBytes`、`mul`、`sub`、`pow(base, exponentBytes)`、`isZero`、`one` 的对象（数在内部表示，只能与同一个对象一起用）；`bignum.multiply(a, b)`、`bignum.add(a, b)` 是字节串的普通乘法与加法。`limbs` 实现要求 N 为奇数。

## 出处与许可证

- `curve25519.js` 移植自 TweetNaCl-js 0.14.5（Dmitry Chestnykh、Devi Mandiri；源自 Bernstein、van Gastel、Janssen、Lange、Schwabe、Smetsers 的 TweetNaCl 20140427），**公有领域**。改动：`modL` 的进位用 `Math.floor`（与 TweetNaCl-js 后续版本相同，避免大中间值越过 32 位），验签时拒绝 S 不小于群阶的签名，私钥统一为 32 字节种子。
- `chacha.js` 的 Poly1305 采用 TweetNaCl-js 中 poly1305-donna-16 的十个 13 位分段布局（公有领域），代码按本仓库风格重写。
- 其余代码为本仓库编写，许可证与仓库相同（MIT）。常数取自标准：SHA 的常数（FIPS 180-4）、AES 的 S 盒在加载时按 FIPS 197 的定义计算、MD5 的表（RFC 1321）、SRP 的 3072 位素数（RFC 5054 附录 A / RFC 3526）。
- 互操作对照（只读其行为，未拷贝代码）：aiohomekit 的 `aiohomekit/crypto/srp.py`（Apache-2.0），aioesphomeapi 的 `aioesphomeapi/_frame_helper/noise.py`、`noise_encryption.py`（MIT）。
- 测试向量：RFC 1321、3174、2202、4231、5869、6070、3610、5054、7748、8032、8439，FIPS 197、NIST SP 800-38A/38C，NIST CAVP 的 GCM 向量（取自 Go 标准库 `crypto/cipher` 的测试），cacophony 的 Noise 向量；见 `tests/crypto-*.test.mjs`。

## 性能注意

- **SRP-3072**：一次客户端计算约是 256 位、512 位与约 1300 位指数的三次 3072 位模幂，合计约 2300 次 3072 位模乘。有 `BigInt()` 时用原生大数（QuickJS、JavaScriptCore 都有）；没有时用 26 位分段的 Montgomery 乘法，每次模乘约 2.8 万次浮点乘加，合计约 6500 万次，解释执行的引擎上可能要数秒。计算是同步的，调用前先让界面显示“正在配对”并用 `setTimeout` 让出一帧。
- **X25519 / Ed25519**：一次 X25519 约 3000 次域乘法（每次 256 次浮点乘加），一次 Ed25519 签名或验签各含两次标量乘，约一万次；有 JIT 时是毫秒级，解释执行时约为几十到几百毫秒。
- **AES** 用查表实现，**GCM 的 GHASH** 逐位计算（每 16 字节 128 轮），适合局域网设备协议的小消息，不适合大批量数据。查表与逐位实现都不是常数时间，对能在同一进程里测时间的攻击者不设防；小程序运行时里没有这类共居者，可以接受。
- 随机数：同步取随机数之前先 `await crypto.random.ready()`；目前各平台的 Dimina 容器都还没有实现 `wx.getRandomValues`，真机上的种子来自 link（一次本机回环上的 HTTP 请求），所以要在建过 link 之后、或者把 link 传给 `ready(link)`。
