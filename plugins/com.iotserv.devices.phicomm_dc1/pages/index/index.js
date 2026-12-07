const oih = require('../../utils/oih.js');
const device = require('../../utils/device.js');

const LABELS = {
  logLed: { en: 'Logo light', zh: '标志灯' },
  wifiLed: { en: 'Wi-Fi light', zh: 'Wi-Fi 灯' },
  plugin7: { en: 'Main switch', zh: '总开关' },
  plugin6: { en: 'Outlet 1', zh: '插口 1' },
  plugin5: { en: 'Outlet 2', zh: '插口 2' },
  plugin4: { en: 'Outlet 3', zh: '插口 3' },
  Voltage: { en: 'Voltage', zh: '电压' },
  Current: { en: 'Current', zh: '电流' },
  ActivePower: { en: 'Active power', zh: '有功功率' },
  ApparentPower: { en: 'Apparent power', zh: '视在功率' },
  ReactivePower: { en: 'Reactive power', zh: '无功功率' },
  PowerFactor: { en: 'Power factor', zh: '功率因数' },
  Energy: { en: 'Energy', zh: '电量' },
};

Page(
  device.httpPage(oih, {
    pollMs: device.POLL_MS,
    timeout: device.DEFAULT_TIMEOUT_MS,
    ota: true,
    texts() {
      return { title: oih.localize({ en: 'Phicomm DC1', zh: '斐讯 DC1' }) };
    },
    load: (api) => device.readJson(api, '/status', device.DEFAULT_TIMEOUT_MS),
    view(status) {
      const on = device.dc1Switches(status);
      const readings = device.dc1Readings(status);
      const label = device.localize(oih, LABELS);
      return {
        switches: device.DC1_SWITCHES.map((key) => ({ key, on: on[key], label: label[key] })),
        readings: device.DC1_READINGS.map((key) => ({
          key,
          label: label[key],
          value: device.formatReading(readings[key], 2),
        })),
      };
    },
    methods: {
      onSwitch(event) {
        const key = event.currentTarget.dataset.key;
        const on = Boolean(event.detail.value);
        const previous = this.data.switches;
        this.setData({
          switches: previous.map((item) => (item.key === key ? Object.assign({}, item, { on }) : item)),
        });
        const command = device.dc1Command(key, on);
        this.send(command.path, command.query).catch(() => this.setData({ switches: previous }));
      },
    },
  }),
);
