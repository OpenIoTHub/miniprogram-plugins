'use strict';

var component = require('../../component.js');

var valueOf = component.valueOf;

Component(
  component.define({
    onToggle: function (event) {
      this.call(valueOf(event) ? 'turn_on' : 'turn_off');
    },
    onBrightnessChanging: function (event) {
      this.setData({ 'v.brightnessText': Math.max(1, Math.round((valueOf(event) * 100) / 255)) + '%' });
    },
    onBrightness: function (event) {
      this.call('turn_on', { brightness: Math.round(valueOf(event)) });
    },
    onKelvinChanging: function (event) {
      this.setData({ 'v.kelvinText': valueOf(event) + ' K' });
    },
    onKelvin: function (event) {
      this.call('turn_on', { color_temp_kelvin: Math.round(valueOf(event)) });
    },
    onHueChanging: function (event) {
      this.setData({ 'v.hueText': valueOf(event) + '°' });
    },
    onHue: function (event) {
      this.call('turn_on', { hs_color: [valueOf(event), this.data.v.saturation] });
    },
    onSaturationChanging: function (event) {
      this.setData({ 'v.saturationText': valueOf(event) + '%' });
    },
    onSaturation: function (event) {
      this.call('turn_on', { hs_color: [this.data.v.hue, valueOf(event)] });
    },
    onEffect: function (event) {
      var effect = this.data.v.effectValues[component.indexOf(event)];
      if (effect !== undefined) this.call('turn_on', { effect: effect });
    },
  })
);
