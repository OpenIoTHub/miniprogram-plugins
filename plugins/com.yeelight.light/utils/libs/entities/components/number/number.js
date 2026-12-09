'use strict';

var component = require('../../component.js');

var valueOf = component.valueOf;

Component(
  component.define({
    onSliding: function (event) {
      this.setData({ 'v.valueText': String(valueOf(event)) });
    },
    onSlide: function (event) {
      this.call('set_value', { value: Number(valueOf(event)) });
    },
    onInput: function (event) {
      this.typed = String(valueOf(event) || '');
    },
    onSet: function () {
      var v = this.data.v;
      if (!v) return;
      var text = this.typed === undefined ? v.valueText : this.typed;
      var value = Number(String(text).replace(',', '.'));
      if (text === '' || isNaN(value)) return;
      this.typed = undefined;
      this.call('set_value', { value: Math.min(v.max, Math.max(v.min, value)) });
    },
  })
);
