'use strict';

var component = require('../../component.js');

var valueOf = component.valueOf;

Component(
  component.define({
    onPositionChanging: function (event) {
      this.setData({ 'v.positionText': valueOf(event) + '%' });
    },
    onPosition: function (event) {
      this.call('set_cover_position', { position: Math.round(valueOf(event)) });
    },
    onTiltChanging: function (event) {
      this.setData({ 'v.tiltText': valueOf(event) + '%' });
    },
    onTilt: function (event) {
      this.call('set_cover_tilt_position', { tilt_position: Math.round(valueOf(event)) });
    },
  })
);
