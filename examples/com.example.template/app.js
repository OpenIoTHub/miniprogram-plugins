'use strict';

// Texts in the languages of the app; oih.localize picks one.
const texts = {
  request: { en: 'Request the device', zh: '请求设备' },
  opened: { en: 'Opened {n} times', zh: '已打开 {n} 次' },
};
const t = (key) => oih.localize(texts[key]);

const endpoint = oih.endpoint;
document.getElementById('name').textContent = endpoint.name;
document.getElementById('address').textContent =
  `${endpoint.protocol}://${endpoint.remoteHost ?? endpoint.host}:${endpoint.remotePort ?? endpoint.port}`;

// The device is reached through the host: oih.device.fetch works like fetch().
const request = document.getElementById('request');
request.textContent = t('request');
request.onclick = async () => {
  const answer = document.getElementById('answer');
  try {
    const response = await oih.device.fetch('/');
    answer.textContent = `HTTP ${response.status}\n${(await response.text()).slice(0, 500)}`;
  } catch (error) {
    oih.ui.toast(String(error.message), { error: true });
  }
};

// Storage is kept by the app; oih.storage.device has separate values for every device.
const count = document.getElementById('count');
oih.storage.device.get('opened').then(async (value) => {
  const opened = (typeof value === 'number' ? value : 0) + 1;
  await oih.storage.device.set('opened', opened);
  count.textContent = t('opened').replace('{n}', opened);
});
