'use strict';

var component = require('../../component.js');

var valueOf = component.valueOf;

Component(
  component.define({
    onPositionChanging: function (event) {
      this.setData({ 'v.positionText': valueOf(event) + '%' });
    },
    onPosition: function (event) {
      this.call('set_valve_position', { position: Math.round(valueOf(event)) });
    },
  })
);
