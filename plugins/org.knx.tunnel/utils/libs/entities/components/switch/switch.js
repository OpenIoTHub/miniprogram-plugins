'use strict';

var component = require('../../component.js');

Component(
  component.define({
    onToggle: function (event) {
      this.call(component.valueOf(event) ? 'turn_on' : 'turn_off');
    },
  })
);
