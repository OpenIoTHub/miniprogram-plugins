const oih = require('./utils/oih.js');

App({
  onLaunch(options) {
    oih.init(options);
  },
});
