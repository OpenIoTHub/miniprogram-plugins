'use strict';

var component = require('../../component.js');

var valueOf = component.valueOf;
var REPEAT_NEXT = { off: 'all', all: 'one', one: 'off' };

Component(
  component.define({
    onPower: function (event) {
      this.call(valueOf(event) ? 'turn_on' : 'turn_off');
    },
    onVolumeChanging: function (event) {
      this.setData({ 'v.volumeText': valueOf(event) + '%' });
    },
    onVolume: function (event) {
      this.call('volume_set', { volume_level: Math.round(valueOf(event)) / 100 });
    },
    onMute: function () {
      this.call('volume_mute', { is_volume_muted: !this.data.v.muted });
    },
    onSource: function (event) {
      var value = this.data.v.source.values[component.indexOf(event)];
      if (value !== undefined) this.call('select_source', { source: value });
    },
    onSoundMode: function (event) {
      var value = this.data.v.soundMode.values[component.indexOf(event)];
      if (value !== undefined) this.call('select_sound_mode', { sound_mode: value });
    },
    onShuffle: function (event) {
      this.call('shuffle_set', { shuffle: !!valueOf(event) });
    },
    onRepeat: function () {
      this.call('repeat_set', { repeat: REPEAT_NEXT[this.data.v.repeat] || 'off' });
    },
  })
);
