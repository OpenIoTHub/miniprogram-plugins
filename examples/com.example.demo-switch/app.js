'use strict';

const texts = {
  on: { en: 'On', zh: '已开启' },
  off: { en: 'Off', zh: '已关闭' },
  brightness: { en: 'Brightness {n}%', zh: '亮度 {n}%' },
  live: { en: 'Live updates', zh: '实时更新' },
  connected: { en: 'connected', zh: '已连接' },
  disconnected: { en: 'disconnected', zh: '已断开' },
  uptime: { en: 'Uptime', zh: '运行时间' },
  seconds: { en: '{n} s', zh: '{n} 秒' },
  matched: { en: 'Opened by', zh: '匹配方式' },
  mdnsType: { en: 'mDNS type', zh: 'mDNS 类型' },
  txt: { en: 'TXT record', zh: 'TXT 记录' },
  manual: { en: 'your choice', zh: '手动选择' },
  console: { en: 'TCP console (port {n})', zh: 'TCP 控制台（端口 {n}）' },
  send: { en: 'Send', zh: '发送' },
  rename: { en: 'Rename', zh: '改名' },
  details: { en: 'Device details', zh: '设备详情' },
  unreachable: { en: 'The device does not answer', zh: '设备没有响应' },
};
const t = (key, n) => oih.localize(texts[key]).replace('{n}', n);
const $ = (id) => document.getElementById(id);

const endpoint = oih.endpoint;
// The port the device itself listens on. For a device behind a gateway
// `endpoint.port` is a port of the app, and `remotePort` is the device's.
const devicePort = endpoint.remotePort ?? endpoint.port;
const consolePort = devicePort + 1;

$('power').textContent = '\u23FB';
$('live-label').textContent = t('live');
$('uptime-label').textContent = t('uptime');
$('matched-label').textContent = t('matched');
$('matched').textContent = t(oih.context.match);
$('console-title').textContent = t('console', consolePort);
$('console-send').textContent = t('send');
$('rename').textContent = t('rename');
$('details').textContent = t('details');

function show(status) {
  $('power').setAttribute('aria-pressed', String(status.on));
  $('state').textContent = t(status.on ? 'on' : 'off');
  $('brightness').value = status.brightness;
  $('brightness-label').textContent = t('brightness', status.brightness);
  $('uptime').textContent = t('seconds', status.uptime);
}

function failed(error) {
  const message = error.code === 'unreachable' ? t('unreachable') : error.message;
  oih.ui.toast(message, { error: true });
}

function post(path, body) {
  return oih.device.json(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

// ---- HTTP: read and change the state

oih.device.json('/api/status').then(show, failed);

$('power').onclick = () => {
  const on = $('power').getAttribute('aria-pressed') !== 'true';
  post('/api/switch', { on }).then(show, failed);
};

$('brightness').oninput = () => {
  $('brightness-label').textContent = t('brightness', $('brightness').value);
};
$('brightness').onchange = () => {
  post('/api/brightness', { value: Number($('brightness').value) }).then(show, failed);
};

// ---- WebSocket: the device pushes its state on every change

function listen() {
  const socket = oih.device.webSocket('/events');
  socket.onopen = () => {
    $('live').textContent = t('connected');
  };
  socket.onmessage = (message) => show(JSON.parse(message.data));
  socket.onclose = () => {
    $('live').textContent = t('disconnected');
    setTimeout(listen, 3000);
  };
}
$('live').textContent = t('disconnected');
listen();

// ---- TCP: a line-based console on the next port (needs permissions.ports)

const decoder = new TextDecoder();
let tcp = null;

function log(line) {
  const element = $('console-log');
  element.textContent += `${line}\n`;
  element.scrollTop = element.scrollHeight;
}

function connectConsole() {
  return new Promise((resolve, reject) => {
    const socket = oih.device.tcp({ port: consolePort });
    socket.onopen = () => {
      tcp = socket;
      resolve(socket);
    };
    socket.onmessage = (message) => log(`< ${decoder.decode(message.data).trimEnd()}`);
    socket.onclose = (event) => {
      tcp = null;
      // 4500: could not connect, 4501: connection error; the reason says why.
      if (event.code !== 1000) {
        log(`! ${event.code} ${event.reason}`);
        reject(new Error(event.reason));
      }
    };
  });
}

$('console-form').onsubmit = async (event) => {
  event.preventDefault();
  const line = $('console-input').value.trim();
  if (!line) return;
  try {
    const socket = tcp ?? (await connectConsole());
    log(`> ${line}`);
    socket.send(`${line}\n`);
  } catch (error) {
    failed(error);
  }
};

// ---- Host methods

$('rename-input').value = endpoint.name;
$('rename-form').onsubmit = async (event) => {
  event.preventDefault();
  const name = $('rename-input').value.trim();
  if (!name) return;
  try {
    // The app stores the name and shows it in its lists and in the title.
    await oih.device.rename(name);
  } catch (error) {
    failed(error);
  }
};

$('details').onclick = () => oih.ui.showDeviceInfo();
