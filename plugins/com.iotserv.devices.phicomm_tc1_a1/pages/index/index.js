const oih = require('../../utils/oih.js');
const device = require('../../utils/device.js');

Page(
  device.httpPage(oih, {
    pollMs: device.TC1_POLL_MS,
    timeout: device.TC1_TIMEOUT_MS,
    ota: false,
    texts() {
      return {
        title: oih.localize({ en: 'Phicomm TC1', zh: '斐讯 TC1' }),
        power: oih.localize({ en: 'Power (W)', zh: '功率' }),
        watt: 'W',
      };
    },
    load: (api) => device.readJson(api, '/status', device.TC1_TIMEOUT_MS),
    view(status) {
      const socket = oih.localize({ en: 'Switch {n}', zh: '开关 {n}' });
      return {
        power: device.formatReading(device.tc1Power(status)),
        slots: device.tc1Slots(status).map((on, index) => ({
          index,
          on,
          label: socket.replace('{n}', String(index + 1)),
        })),
      };
    },
    methods: {
      onSlot(event) {
        const index = Number(event.currentTarget.dataset.index);
        const on = Boolean(event.detail.value);
        const previous = this.data.slots.map((item) => item.on);
        const slots = this.data.slots.map((item, i) =>
          i === index ? Object.assign({}, item, { on }) : item,
        );
        this.setData({ slots });
        const command = device.tc1Command(slots.map((item) => item.on));
        this.send(command.path, command.query).catch(() => {
          this.setData({
            slots: this.data.slots.map((item, i) => Object.assign({}, item, { on: previous[i] })),
          });
        });
      },
    },
  }),
);
