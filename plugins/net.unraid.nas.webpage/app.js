const oih = require('./utils/oih.js');

App({
  globalData: {
    cookie: '',
    csrf: '',
  },
  onLaunch(options) {
    try {
      oih.init(options);
    } catch (error) {
      console.warn(error.message);
    }
  },
});
