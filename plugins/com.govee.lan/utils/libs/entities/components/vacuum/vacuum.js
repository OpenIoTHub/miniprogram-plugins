'use strict';

var component = require('../../component.js');

Component(
  component.define({
    onFanSpeed: function (event) {
      var value = this.data.v.fanSpeed.values[component.indexOf(event)];
      if (value !== undefined) this.call('set_fan_speed', { fan_speed: value });
    },
  })
);
