'use strict';

var component = require('../../component.js');

Component(
  component.define({
    onPress: function () {
      this.call('press');
    },
  })
);
