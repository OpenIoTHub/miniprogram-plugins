'use strict';
var oih = require('./utils/oih.js');

App({
  onLaunch: function (options) {
    try {
      oih.init(options);
    } catch (e) {}
  }
});
