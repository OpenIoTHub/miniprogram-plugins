const oih = require('../../utils/oih.js');
const device = require('../../utils/device.js');

Page(
  device.httpPage(oih, {
    pollMs: device.POLL_MS,
    timeout: device.DEFAULT_TIMEOUT_MS,
    ota: false,
    texts() {
      return { title: oih.localize({ en: 'One-key switch', zh: '一键开关' }) };
    },
    load: (api) => device.readJson(api, '/status', device.DEFAULT_TIMEOUT_MS),
    view(status) {
      return { on: device.oneKeyOn(status) };
    },
    methods: {
      onToggle() {
        const on = !this.data.on;
        this.setData({ on });
        const command = device.oneKeyCommand(on);
        this.send(command.path, command.query).catch(() => this.setData({ on: !on }));
      },
    },
  }),
);
