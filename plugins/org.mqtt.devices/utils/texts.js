// The texts of the pages; oih.localize picks the app's language.

const oih = require('./oih.js');

const texts = {
  noLink: {
    en: 'This mini program needs a newer OpenIoTHub app (the link).',
    zh: '这个小程序需要更新版本的 OpenIoTHub 应用（link）。',
  },
  setupTitle: { en: 'Connect to an MQTT broker', zh: '连接 MQTT 服务器' },
  setupHint: {
    en: 'Devices that announce themselves over MQTT (Home Assistant discovery: Zigbee2MQTT, ESPHome, Tasmota, Shelly, OpenMQTTGateway…, or Tasmota\'s own discovery) appear here.',
    zh: '通过 MQTT 自动发现的设备会显示在这里（Home Assistant 发现：Zigbee2MQTT、ESPHome、Tasmota、Shelly、OpenMQTTGateway 等，或 Tasmota 自带的发现）。',
  },
  addBroker: { en: 'Add a broker', zh: '添加服务器' },
  brokers: { en: 'Brokers', zh: '服务器' },
  settings: { en: 'Broker settings', zh: '服务器设置' },
  devices: { en: 'Devices', zh: '设备' },
  allDevices: { en: 'All devices', zh: '所有设备' },
  noEntities: {
    en: 'No device has announced itself yet. Turn on discovery in your devices (Home Assistant discovery, or SetOption19 for Tasmota).',
    zh: '还没有设备发布发现信息。请在设备中开启自动发现（Home Assistant 发现，或 Tasmota 的 SetOption19）。',
  },
  counts: { en: '{devices} devices · {entities} entities', zh: '{devices} 个设备 · {entities} 个实体' },
  skipped: { en: '{n} components not supported', zh: '{n} 个组件不受支持' },
  idle: { en: 'Not connected', zh: '未连接' },
  connecting: { en: 'Connecting to {name}…', zh: '正在连接 {name}…' },
  connected: { en: 'Connected to {name}', zh: '已连接 {name}' },
  waiting: { en: 'Disconnected ({message}), trying again in {s} s…', zh: '已断开（{message}），{s} 秒后重试…' },
  closed: { en: 'Not connected: {message}', zh: '未连接：{message}' },
  retry: { en: 'Connect again', zh: '重新连接' },
  gone: { en: 'This device record was removed.', zh: '这个设备记录已被移除。' },
  brokerGone: { en: 'The broker of this device was removed; add it again.', zh: '这个设备所属的服务器已被移除，请重新添加。' },
  waitingDevice: { en: 'Waiting for the device to announce itself…', zh: '正在等待设备发布发现信息…' },
  // Broker form.
  name: { en: 'Name', zh: '名称' },
  host: { en: 'Host', zh: '地址' },
  port: { en: 'Port', zh: '端口' },
  transport: { en: 'Connection', zh: '连接方式' },
  tcp: { en: 'MQTT (TCP)', zh: 'MQTT（TCP）' },
  tls: { en: 'MQTT over TLS', zh: 'MQTT over TLS' },
  ws: { en: 'WebSocket', zh: 'WebSocket' },
  wss: { en: 'Secure WebSocket', zh: '安全 WebSocket' },
  path: { en: 'WebSocket path', zh: 'WebSocket 路径' },
  verify: { en: 'Verify the certificate', zh: '验证证书' },
  verifyHint: { en: 'Turn off for a broker with a self-signed certificate.', zh: '服务器使用自签名证书时请关闭。' },
  username: { en: 'User name', zh: '用户名' },
  password: { en: 'Password', zh: '密码' },
  clientId: { en: 'Client ID (optional)', zh: '客户端 ID（可选）' },
  ha: { en: 'Home Assistant discovery', zh: 'Home Assistant 发现' },
  haPrefix: { en: 'Discovery prefix', zh: '发现前缀' },
  tasmota: { en: 'Tasmota discovery', zh: 'Tasmota 发现' },
  tasmotaPrefix: { en: 'Tasmota discovery prefix', zh: 'Tasmota 发现前缀' },
  save: { en: 'Test and save', zh: '测试并保存' },
  cancel: { en: 'Cancel', zh: '取消' },
  remove: { en: 'Remove', zh: '移除' },
  removeBroker: { en: 'Remove {name} and its settings? Device records of it stay until you remove them.', zh: '移除 {name} 及其设置？其设备记录会保留，直到你移除它们。' },
  testing: { en: 'Connecting…', zh: '正在连接…' },
  saved: { en: 'Saved', zh: '已保存' },
  needHost: { en: 'Enter the broker\'s address.', zh: '请输入服务器地址。' },
  badPort: { en: 'A port is a number from 1 to 65535.', zh: '端口是 1 到 65535 之间的数字。' },
  passwordNeedsUser: { en: 'A password needs a user name.', zh: '填写密码时需要填写用户名。' },
  tlsUnavailable: {
    en: 'MQTT over TLS is greyed out: this version of the OpenIoTHub app cannot make TLS connections through the gateway. Update the app to use it.',
    zh: 'MQTT over TLS 不可用：当前版本的 OpenIoTHub 应用不能经网关建立 TLS 连接。更新应用后即可使用。',
  },
  wssDirect: {
    en: 'Without TLS in this app, a secure WebSocket connects straight from the phone: the broker must be reachable from it and have a certificate the phone trusts.',
    zh: '当前应用不支持 TLS，安全 WebSocket 将直接从手机连接：服务器必须能从手机访问，且证书须受手机信任。',
  },
  // Devices page.
  found: { en: 'Devices on this broker', zh: '这个服务器上的设备' },
  records: { en: 'Added to OpenIoTHub', zh: '已添加到 OpenIoTHub' },
  addHint: {
    en: 'Add a device to open it straight from the device list of OpenIoTHub.',
    zh: '添加设备后，可以直接从 OpenIoTHub 的设备列表打开它。',
  },
  added: { en: 'added', zh: '已添加' },
  add: { en: 'Add', zh: '添加' },
  none: { en: 'None yet.', zh: '暂无。' },
  removeRecord: { en: 'Remove {name} from OpenIoTHub?', zh: '从 OpenIoTHub 移除 {name}？' },
  offline: { en: 'offline', zh: '离线' },
  // Errors.
  forbidden: { en: 'The broker refused the user name or password.', zh: '服务器拒绝了用户名或密码。' },
  refused: { en: 'The broker refused the connection: {message}', zh: '服务器拒绝连接：{message}' },
  unreachable: { en: 'The broker does not answer: {message}', zh: '服务器没有响应：{message}' },
  noTls: {
    en: 'This version of the OpenIoTHub app cannot open TLS connections yet. Update the app, or use the plain MQTT port (1883) or a WebSocket.',
    zh: '当前版本的 OpenIoTHub 应用还不能建立 TLS 连接。请更新应用，或使用普通 MQTT 端口（1883）或 WebSocket。',
  },
  tls_certificate: {
    en: 'The broker\'s certificate does not verify. For a self-signed certificate turn off "Verify the certificate".',
    zh: '服务器证书验证失败。若是自签名证书，请关闭「验证证书」。',
  },
  tls_handshake: { en: 'The TLS handshake failed: {message}', zh: 'TLS 握手失败：{message}' },
};

function t(key, values) {
  const text = texts[key] ? oih.localize(texts[key]) : key;
  return text.replace(/\{(\w+)\}/g, (match, name) => (values && values[name] !== undefined ? values[name] : match));
}

function messageOf(error) {
  if (!error) return '';
  const code = error.code;
  if (code === 'forbidden' && /permissions\.network/.test(error.message)) return error.message;
  if (code === 'forbidden') return t('forbidden');
  if (code === 'unsupported' && /TLS/.test(error.message)) return t('noTls');
  if (code === 'tls_certificate') return t('tls_certificate');
  if (code === 'tls_handshake') return t('tls_handshake', { message: error.message });
  if (code === 'refused') return t('refused', { message: error.message });
  if (code === 'unreachable' || code === 'timeout' || code === 'closed' || code === 'unavailable') {
    return t('unreachable', { message: error.message });
  }
  return error.message || String(error);
}

module.exports = { t, messageOf };
