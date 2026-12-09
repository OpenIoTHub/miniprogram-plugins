'use strict';

var component = require('../../component.js');

var valueOf = component.valueOf;

/** Steps of the target are sent once the taps stop for this long. */
var STEP_DELAY = 600;

var PICKERS = {
  fan: ['set_fan_mode', 'fan_mode'],
  preset: ['set_preset_mode', 'preset_mode'],
  swing: ['set_swing_mode', 'swing_mode'],
  swingH: ['set_swing_horizontal_mode', 'swing_horizontal_mode'],
};

function rounded(value, step, places) {
  return Number((Math.round(value / step) * step).toFixed(places));
}

Component(
  component.define({
    onPower: function (event) {
      this.call(valueOf(event) ? 'turn_on' : 'turn_off');
    },
    onStep: function (event) {
      var v = this.data.v;
      if (!v || !v.available) return;
      var dataset = event.currentTarget.dataset;
      var delta = Number(dataset.delta) * v.step;
      var patch = {};
      var data;
      if (dataset.which === 'temperature') {
        var start = v.target === null ? (v.min + v.max) / 2 : v.target;
        var target = rounded(Math.min(v.max, Math.max(v.min, start + delta)), v.step, v.places);
        patch['v.target'] = target;
        patch['v.targetText'] = target.toFixed(v.places);
        data = { temperature: target };
      } else {
        var low = v.low === null ? v.min : v.low;
        var high = v.high === null ? v.max : v.high;
        if (dataset.which === 'low') low = rounded(Math.min(high, Math.max(v.min, low + delta)), v.step, v.places);
        else high = rounded(Math.min(v.max, Math.max(low, high + delta)), v.step, v.places);
        patch['v.low'] = low;
        patch['v.high'] = high;
        patch['v.lowText'] = low.toFixed(v.places);
        patch['v.highText'] = high.toFixed(v.places);
        data = { target_temp_low: low, target_temp_high: high };
      }
      this.setData(patch);
      var self = this;
      if (this.stepTimer) clearTimeout(this.stepTimer);
      this.stepTimer = setTimeout(function () {
        self.stepTimer = null;
        self.call('set_temperature', data);
      }, STEP_DELAY);
    },
    onMode: function (event) {
      var mode = event.currentTarget.dataset.mode;
      if (mode) this.call('set_hvac_mode', { hvac_mode: mode });
    },
    onPick: function (event) {
      var kind = event.currentTarget.dataset.kind;
      var target = PICKERS[kind];
      var list = this.data.v && this.data.v[kind];
      if (!target || !list) return;
      var value = list.values[component.indexOf(event)];
      if (value === undefined) return;
      var data = {};
      data[target[1]] = value;
      this.call(target[0], data);
    },
    onHumidityChanging: function (event) {
      this.setData({ 'v.humidityText': valueOf(event) + '%' });
    },
    onHumidity: function (event) {
      this.call('set_humidity', { humidity: valueOf(event) });
    },
  }, {
    detached: function () {
      if (this.stepTimer) clearTimeout(this.stepTimer);
      this.stepTimer = null;
    },
  })
);
