'use strict';

var component = require('../../component.js');

Component(
  component.define({
    onCode: function (event) {
      this.code = String(component.valueOf(event) || '');
    },
    onAct: function (event) {
      var v = this.data.v;
      if (!v) return;
      var service = event.currentTarget.dataset.service || v.action;
      var data = {};
      if (v.needsCode && this.code) data.code = this.code;
      this.call(service, data);
    },
  })
);
