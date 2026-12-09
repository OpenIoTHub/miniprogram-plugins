'use strict';

var component = require('../../component.js');

Component(
  component.define({
    onSelect: function (event) {
      var value = this.data.v.options.values[component.indexOf(event)];
      if (value !== undefined) this.call('select_option', { option: value });
    },
  })
);
