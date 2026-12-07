const oih = require('./utils/oih.js');

App({
  globalData: { token: '' },
  onLaunch(options) {
    try { oih.init(options); } catch (error) { console.warn(error.message); }
  },
});
