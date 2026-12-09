'use strict';

var component = require('../../component.js');

var valueOf = component.valueOf;

Component(
  component.define({
    onPower: function (event) {
      this.call(valueOf(event) ? 'turn_on' : 'turn_off');
    },
    onSpeedChanging: function (event) {
      this.setData({ 'v.percentageText': Math.round(valueOf(event)) + '%' });
    },
    onSpeed: function (event) {
      this.call('set_percentage', { percentage: valueOf(event) });
    },
    onOscillate: function (event) {
      this.call('oscillate', { oscillating: !!valueOf(event) });
    },
    onDirection: function () {
      var v = this.data.v;
      if (v) this.call('set_direction', { direction: v.direction === 'forward' ? 'reverse' : 'forward' });
    },
    onPreset: function (event) {
      var value = this.data.v.preset.values[component.indexOf(event)];
      if (value !== undefined) this.call('set_preset_mode', { preset_mode: value });
    },
  })
);
