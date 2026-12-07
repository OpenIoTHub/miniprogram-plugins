const oih = require('../../utils/oih.js');
const device = require('../../utils/device.js');

Page(
  device.httpPage(oih, {
    pollMs: device.POLL_MS,
    timeout: device.DEFAULT_TIMEOUT_MS,
    ota: true,
    texts() {
      return {
        title: oih.localize({ en: 'Temperature and humidity', zh: '温湿度' }),
        temperature: oih.localize({ en: 'Temperature', zh: '温度' }),
        humidity: oih.localize({ en: 'Humidity', zh: '湿度' }),
      };
    },
    load: (api) => device.readJson(api, '/status', device.DEFAULT_TIMEOUT_MS),
    view(status) {
      return {
        temperature: device.formatReading(status.temperature),
        humidity: device.formatReading(status.humidity),
      };
    },
  }),
);
