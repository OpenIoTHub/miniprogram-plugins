const oih = require('../../utils/oih.js');
const device = require('../../utils/device.js');
const api = require('../../utils/api.js');

const TEXTS = {
  title: { en: 'Screen', zh: '屏幕截图' },
  back: { en: 'Back', zh: '返回' },
  home: { en: 'Home', zh: '桌面' },
  refresh: { en: 'Refresh screen', zh: '刷新画面' },
};

Page({
  data: { error: '', style: '', shot: '', t: {} },

  onLoad(query) {
    oih.ready(query).then(
      () => {
        const t = device.localize(oih, TEXTS);
        this.setData({ style: oih.themeStyle(), t });
        oih.ui.setTitle(t.title).catch(() => {});
        this.refresh();
      },
      (error) => this.setData({ error: error.message }),
    );
  },

  refresh() {
    this.setData({ shot: oih.device.url(`/get-image?time=${Date.now()}`) });
  },

  onRefresh() {
    this.refresh();
  },

  onKey(event) {
    const command = api.keyCommand(event.currentTarget.dataset.key);
    device.requestDevice(oih, command.path, command.query).then(
      () => setTimeout(() => this.refresh(), 400),
      (error) => oih.ui.toast(error.message, { error: true }),
    );
  },
});
