const oih = require('../../utils/oih.js');

// Texts in the languages of the app; oih.localize picks one.
const texts = {
  request: { en: 'Request the device', zh: '请求设备' },
  opened: { en: 'Opened {n} times', zh: '已打开 {n} 次' },
};

function addressOf(endpoint) {
  const host = endpoint.remoteHost !== null ? endpoint.remoteHost : endpoint.host;
  const port = endpoint.remotePort !== null ? endpoint.remotePort : endpoint.port;
  return `${endpoint.protocol}://${host}:${port}`;
}

Page({
  data: {
    error: '',
    style: '',
    name: '',
    address: '',
    requestLabel: '',
    answer: '',
    opened: '',
  },

  onLoad(query) {
    oih
      .ready(query)
      .then(() => this.show())
      .catch((error) => this.setData({ error: error.message }));
  },

  show() {
    const endpoint = oih.endpoint;
    this.setData({
      style: oih.themeStyle(),
      name: endpoint.name,
      address: addressOf(endpoint),
      requestLabel: oih.localize(texts.request),
    });
    // oih.storage.device keeps separate values for every device.
    oih.storage.device.get('opened').then((value) => {
      const opened = (typeof value === 'number' ? value : 0) + 1;
      this.setData({ opened: oih.localize(texts.opened).replace('{n}', opened) });
      return oih.storage.device.set('opened', opened);
    });
  },

  onRequest() {
    // The device is reached with wx.request; oih.device.request builds its address.
    oih.device
      .request('/', { dataType: 'text' })
      .then((result) => {
        const body = typeof result.data === 'string' ? result.data : JSON.stringify(result.data);
        this.setData({ answer: `HTTP ${result.statusCode}\n${body.slice(0, 500)}` });
      })
      .catch((error) => oih.ui.toast(error.message, { error: true }));
  },
});
