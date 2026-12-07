const oih = require('../../utils/oih.js');
const device = require('../../utils/device.js');

Page(
  device.httpPage(oih, {
    pollMs: null,
    timeout: device.DEFAULT_TIMEOUT_MS,
    ota: true,
    initial: {
      on: true,
      red: 0,
      green: 0,
      blue: 255,
      brightness: 255,
      effect: 0,
      effects: device.EFFECTS.slice(),
    },
    texts() {
      return {
        title: oih.localize({ en: 'Color LED', zh: '彩色灯' }),
        power: oih.localize({ en: 'Switch', zh: '开关' }),
        effect: oih.localize({ en: 'Effect', zh: '特效' }),
        speed: oih.localize({ en: 'Speed', zh: '速度' }),
        faster: oih.localize({ en: 'Faster', zh: '加快' }),
        slower: oih.localize({ en: 'Slower', zh: '减慢' }),
        red: oih.localize({ en: 'Red', zh: '红' }),
        green: oih.localize({ en: 'Green', zh: '绿' }),
        blue: oih.localize({ en: 'Blue', zh: '蓝' }),
        brightness: oih.localize({ en: 'Brightness', zh: '亮度' }),
      };
    },
    methods: {
      color() {
        if (!this._rgb) {
          this._rgb = {
            red: this.data.red,
            green: this.data.green,
            blue: this.data.blue,
            brightness: this.data.brightness,
          };
        }
        return this._rgb;
      },

      pump() {
        const job = device.enqueueColor(this._colorq, this.color());
        if (!job) return;
        const run = (color) => {
          const command = device.rgbaColorQuery(color.red, color.green, color.blue, color.brightness);
          this.send(command.path, command.query).then(
            () => {
              const next = device.finishColor(this._colorq);
              if (next) run(next);
            },
            (error) => {
              oih.ui.toast(error.message, { error: true });
              const next = device.finishColor(this._colorq);
              if (next) run(next);
            },
          );
        };
        run(job);
      },

      onChannel(event) {
        const channel = event.currentTarget.dataset.channel;
        const value = Number(event.detail.value);
        this.color()[channel] = value;
        this.setData({ [channel]: value, on: channel === 'brightness' ? value > 0 : this.data.on });
        this.pump();
      },

      onPower(event) {
        const on = Boolean(event.detail.value);
        const command = device.rgbaPowerQuery(on);
        this.send(command.path, command.query).then(
          () => {
            const brightness = on ? 255 : 0;
            this.color().brightness = brightness;
            this.setData({ on, brightness });
          },
          (error) => oih.ui.toast(error.message, { error: true }),
        );
      },

      onEffect(event) {
        const effect = Number(event.detail.value);
        const command = device.rgbaEffectQuery(effect);
        this.send(command.path, command.query).then(
          () => this.setData({ effect }),
          (error) => oih.ui.toast(error.message, { error: true }),
        );
      },

      onSpeed(event) {
        const command = device.rgbaSpeedQuery(event.currentTarget.dataset.direction);
        this.send(command.path, command.query).catch((error) => oih.ui.toast(error.message, { error: true }));
      },
    },
  }),
);
