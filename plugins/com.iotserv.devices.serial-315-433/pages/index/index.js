const oih = require('../../utils/oih.js');
const device = require('../../utils/device.js');

Page(
  device.httpPage(oih, {
    pollMs: null,
    timeout: device.DEFAULT_TIMEOUT_MS,
    ota: true,
    texts() {
      return {
        title: oih.localize({ en: '315/433 remote', zh: '315/433 遥控' }),
        up: oih.localize({ en: 'Up', zh: '上' }),
        down: oih.localize({ en: 'Down', zh: '下' }),
      };
    },
    methods: {
      onPress(event) {
        const command = device.rfCommand(event.currentTarget.dataset.button);
        this.send(command.path, command.query).catch((error) => oih.ui.toast(error.message, { error: true }));
      },
    },
  }),
);
