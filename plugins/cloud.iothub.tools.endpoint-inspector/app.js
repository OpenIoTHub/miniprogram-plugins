'use strict';

const texts = {
  http: { en: 'HTTP', zh: 'HTTP' },
  tcp: { en: 'TCP', zh: 'TCP' },
  udp: { en: 'UDP', zh: 'UDP' },
  context: { en: 'Context', zh: '初始化参数' },
  send: { en: 'Send', zh: '发送' },
  tls: { en: 'HTTPS', zh: 'HTTPS' },
  hex: { en: 'Hex', zh: '十六进制' },
  newline: { en: 'Append a line break', zh: '末尾加换行' },
  connect: { en: 'Connect', zh: '连接' },
  disconnect: { en: 'Disconnect', zh: '断开' },
  connected: { en: 'connected', zh: '已连接' },
  connecting: { en: 'connecting…', zh: '连接中…' },
  closed: { en: 'not connected', zh: '未连接' },
  badHex: { en: 'That is not hex, for example: 48 65 6c 6c 6f', zh: '不是十六进制，例如：48 65 6c 6c 6f' },
  copy: { en: 'Copy', zh: '复制' },
  address: { en: 'Address', zh: '地址' },
  through: { en: 'Reached through', zh: '经由' },
  protocol: { en: 'Protocol', zh: '协议' },
  model: { en: 'Model', zh: '型号' },
  mdnsType: { en: 'mDNS type', zh: 'mDNS 类型' },
  origin: { en: 'Origin', zh: '来源' },
  matched: { en: 'Opened by', zh: '匹配方式' },
  bytes: { en: '{n} bytes', zh: '{n} 字节' },
};
const t = (key, n) => oih.localize(texts[key]).replace('{n}', n);
const $ = (id) => document.getElementById(id);

const endpoint = oih.endpoint;

function failed(error) {
  oih.ui.toast(String(error.message || error), { error: true });
}

function append(id, line) {
  const element = $(id);
  element.textContent += `${line}\n`;
  element.scrollTop = element.scrollHeight;
}

/** The bytes for what was typed, or null (after telling the user) when hex was asked for and it is not hex. */
function payload(text, hex, newline) {
  if (!hex) return Bytes.fromText(newline ? `${text}\n` : text);
  const bytes = Bytes.fromHex(text);
  if (!bytes) failed(new Error(t('badHex')));
  return bytes;
}

// ---- The endpoint

$('endpoint-title').textContent = endpoint.name;
const facts = [
  [t('address'), `${endpoint.remoteHost ?? endpoint.host}:${endpoint.remotePort ?? endpoint.port}`],
  endpoint.origin === 'tunnel' ? [t('through'), `${endpoint.host}:${endpoint.port}`] : null,
  [t('protocol'), endpoint.protocol],
  [t('origin'), endpoint.origin],
  [t('matched'), oih.context.match],
  endpoint.model ? [t('model'), endpoint.model] : null,
  endpoint.mdnsType ? [t('mdnsType'), endpoint.mdnsType] : null,
];
for (const fact of facts) {
  if (!fact) continue;
  const term = document.createElement('dt');
  const value = document.createElement('dd');
  term.textContent = fact[0];
  value.textContent = fact[1];
  $('endpoint').append(term, value);
}

// ---- Tabs: a UDP port only has the UDP tab, a TCP port has HTTP and TCP

const available = endpoint.protocol === 'udp' ? ['udp', 'context'] : ['http', 'tcp', 'context'];

function select(tab) {
  for (const button of document.querySelectorAll('#tabs button')) {
    button.setAttribute('aria-selected', String(button.dataset.tab === tab));
  }
  for (const panel of document.querySelectorAll('[data-panel]')) {
    panel.hidden = panel.dataset.panel !== tab;
  }
  oih.storage.set('tab', tab);
}

for (const button of document.querySelectorAll('#tabs button')) {
  button.textContent = t(button.dataset.tab);
  button.hidden = !available.includes(button.dataset.tab);
  button.onclick = () => select(button.dataset.tab);
}
select(available[0]);
// Come back to the tab that was used last, if this endpoint has it.
oih.storage.get('tab').then((tab) => {
  if (available.includes(tab)) select(tab);
});

// ---- HTTP

$('http-send').textContent = t('send');
$('http-tls-label').textContent = t('tls');

$('http-form').onsubmit = async (event) => {
  event.preventDefault();
  const method = $('http-method').value;
  const body = $('http-body').value;
  const answer = $('http-answer');
  answer.textContent = '…';
  const started = performance.now();
  try {
    const response = await oih.device.fetch(
      $('http-path').value,
      { method, body: method === 'GET' || method === 'HEAD' || body === '' ? undefined : body },
      { https: $('http-tls').checked },
    );
    const bytes = new Uint8Array(await response.arrayBuffer());
    const elapsed = Math.round(performance.now() - started);
    const headers = Array.from(response.headers, ([name, value]) => `${name}: ${value}`).join('\n');
    answer.textContent =
      `HTTP ${response.status} ${response.statusText}  ·  ${t('bytes', bytes.length)}  ·  ${elapsed} ms\n` +
      `${headers}\n\n${Bytes.describe(bytes.subarray(0, 8192))}`;
  } catch (error) {
    answer.textContent = '';
    failed(error);
  }
};

// ---- TCP

let tcp = null;

function showTcp(state) {
  $('tcp-state').textContent = t(state);
  $('tcp-connect').textContent = t(state === 'closed' ? 'connect' : 'disconnect');
}

$('tcp-send').textContent = t('send');
$('tcp-hex-label').textContent = t('hex');
$('tcp-newline-label').textContent = t('newline');
showTcp('closed');

function connectTcp() {
  return new Promise((resolve, reject) => {
    showTcp('connecting');
    const socket = oih.device.tcp();
    tcp = socket;
    socket.onopen = () => {
      showTcp('connected');
      resolve(socket);
    };
    socket.onmessage = (message) => append('tcp-log', `< ${Bytes.describe(new Uint8Array(message.data))}`);
    socket.onclose = (closed) => {
      if (tcp === socket) tcp = null;
      showTcp('closed');
      append('tcp-log', `! ${closed.code} ${closed.reason}`);
      reject(new Error(closed.reason || String(closed.code)));
    };
  });
}

$('tcp-connect').onclick = () => {
  if (tcp) tcp.close(1000);
  else connectTcp().catch(failed);
};

$('tcp-form').onsubmit = async (event) => {
  event.preventDefault();
  const bytes = payload($('tcp-input').value, $('tcp-hex').checked, $('tcp-newline').checked);
  if (!bytes) return;
  try {
    const socket = tcp && tcp.readyState === WebSocket.OPEN ? tcp : await connectTcp();
    socket.send(bytes);
    append('tcp-log', `> ${Bytes.describe(bytes)}`);
  } catch (error) {
    failed(error);
  }
};

// ---- UDP: one socket for the life of the page, one message is one datagram

let udp = null;

function openUdp() {
  return new Promise((resolve, reject) => {
    const socket = oih.device.udp();
    socket.onopen = () => {
      udp = socket;
      resolve(socket);
    };
    socket.onmessage = (message) => append('udp-log', `< ${Bytes.describe(new Uint8Array(message.data))}`);
    socket.onclose = (closed) => {
      if (udp === socket) udp = null;
      if (closed.code !== 1000) append('udp-log', `! ${closed.code} ${closed.reason}`);
      reject(new Error(closed.reason || String(closed.code)));
    };
  });
}

$('udp-send').textContent = t('send');
$('udp-hex-label').textContent = t('hex');

$('udp-form').onsubmit = async (event) => {
  event.preventDefault();
  const bytes = payload($('udp-input').value, $('udp-hex').checked, false);
  if (!bytes) return;
  try {
    const socket = udp ?? (await openUdp());
    socket.send(bytes);
    append('udp-log', `> ${Bytes.describe(bytes)}`);
  } catch (error) {
    failed(error);
  }
};

// ---- Context

const contextText = JSON.stringify(oih.context, null, 2);
$('context').textContent = contextText;
$('context-copy').textContent = t('copy');
$('context-copy').onclick = () => oih.ui.copy(contextText);
