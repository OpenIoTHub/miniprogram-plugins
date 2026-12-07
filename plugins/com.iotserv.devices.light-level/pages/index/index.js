const oih = require('../../utils/oih.js');
const device = require('../../utils/device.js');

Page(
  device.httpPage(oih, {
    pollMs: device.POLL_MS,
    timeout: device.DEFAULT_TIMEOUT_MS,
    ota: true,
    texts() {
      return { title: oih.localize({ en: 'Light level', zh: '光照' }) };
    },
    load: (api) => device.readJson(api, '/status', device.DEFAULT_TIMEOUT_MS),
    view(status) {
      return { level: device.formatReading(status.lightLevel) };
    },
  }),
);
