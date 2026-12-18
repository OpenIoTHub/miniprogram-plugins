const oih = require('./utils/oih.js');

App({
  onLaunch(options) {
    try {
      oih.init(options);
    } catch (error) {
      console.warn(error.message);
    }
  },
});
