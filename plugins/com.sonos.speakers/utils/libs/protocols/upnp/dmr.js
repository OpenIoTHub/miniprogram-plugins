// The DLNA media renderer (UPnP MediaRenderer: AVTransport and
// RenderingControl) as a media_player of libs/entities, after the profile
// that Home Assistant's dlna_dmr uses (async-upnp-client 0.49.1). The state
// is read by polling (`poll`), because GENA events cannot reach a mini
// program (gena.js).

'use strict';

var didl = require('./didl.js');
var soap = require('./soap.js');

var AV_TRANSPORT = 'urn:schemas-upnp-org:service:AVTransport:1';
var RENDERING_CONTROL = 'urn:schemas-upnp-org:service:RenderingControl:1';
var CONNECTION_MANAGER = 'urn:schemas-upnp-org:service:ConnectionManager:1';
var MEDIA_RENDERER = 'urn:schemas-upnp-org:device:MediaRenderer:1';

/** media_player's supported_features bits (libs/entities FEATURES.media_player). */
var F = {
  PAUSE: 1,
  SEEK: 2,
  VOLUME_SET: 4,
  VOLUME_MUTE: 8,
  PREVIOUS_TRACK: 16,
  NEXT_TRACK: 32,
  PLAY_MEDIA: 512,
  STOP: 4096,
  PLAY: 16384,
  SHUFFLE_SET: 32768,
  SELECT_SOUND_MODE: 65536,
  REPEAT_SET: 262144,
};

/** AVTransport's TransportState → media_player state. */
var STATES = {
  PLAYING: 'playing',
  TRANSITIONING: 'playing',
  PAUSED_PLAYBACK: 'paused',
  PAUSED_RECORDING: 'paused',
  STOPPED: 'idle',
  NO_MEDIA_PRESENT: 'idle',
  RECORDING: 'playing',
};

// The play modes to try for (shuffle, repeat), best first, as Home
// Assistant's dlna_dmr orders them: one table when shuffle is set, one when
// repeat is set.
var SHUFFLE_MODES = {
  'false/off': ['NORMAL'],
  'false/one': ['REPEAT_ONE', 'REPEAT_ALL', 'NORMAL'],
  'false/all': ['REPEAT_ALL', 'REPEAT_ONE', 'NORMAL'],
  'true/off': ['SHUFFLE', 'RANDOM', 'NORMAL'],
  'true/one': ['RANDOM', 'SHUFFLE', 'REPEAT_ONE', 'NORMAL'],
  'true/all': ['RANDOM', 'SHUFFLE', 'REPEAT_ALL', 'NORMAL'],
};
var REPEAT_MODES = {
  'false/off': ['NORMAL'],
  'false/one': ['REPEAT_ONE', 'REPEAT_ALL', 'NORMAL'],
  'false/all': ['REPEAT_ALL', 'REPEAT_ONE', 'NORMAL'],
  'true/off': ['SHUFFLE', 'RANDOM', 'NORMAL'],
  'true/one': ['REPEAT_ONE', 'RANDOM', 'SHUFFLE', 'NORMAL'],
  'true/all': ['RANDOM', 'REPEAT_ALL', 'SHUFFLE', 'NORMAL'],
};

function shuffleOf(mode) {
  if (!mode || mode === 'VENDOR_DEFINED') return null;
  return mode === 'SHUFFLE' || mode === 'RANDOM';
}

function repeatOf(mode) {
  if (!mode || mode === 'VENDOR_DEFINED') return null;
  if (mode === 'REPEAT_ONE') return 'one';
  if (mode === 'REPEAT_ALL' || mode === 'RANDOM') return 'all';
  return 'off';
}

function ignore() {
  return null;
}

function delay(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

/**
 * A renderer on a loaded upnp Device (device.js). `options.instanceId`
 * (0). Call `prepare()` once, then `poll()` as often as the page wants.
 */
function Renderer(device, options) {
  this.device = device;
  this.instanceId = (options && options.instanceId) || 0;
  this.av = device.service(AV_TRANSPORT);
  this.rc = device.service(RENDERING_CONTROL);
  this.cm = device.service(CONNECTION_MANAGER);
  if (!this.av && !this.rc) throw soap.UpnpError('unsupported', 'the device has neither AVTransport nor RenderingControl');
  this.volumeRange = { min: 0, max: 100 };
  this.playModes = [];
  this.canSeekRelTime = false;
  this.presets = [];
  this.last = null;
}

/** Reads the SCPDs (tolerating broken ones) and the presets. Resolves with the renderer. */
Renderer.prototype.prepare = function () {
  var self = this;
  return Promise.all([this.av ? this.av.loadScpd() : null, this.rc ? this.rc.loadScpd() : null]).then(function () {
    var volume = self.rc && self.rc.variable('Volume');
    if (volume && volume.range && volume.range.max !== null && volume.range.max > (volume.range.min || 0)) {
      self.volumeRange = { min: volume.range.min || 0, max: volume.range.max };
    }
    var playMode = self.av && self.av.variable('CurrentPlayMode');
    self.playModes = playMode && playMode.allowed ? playMode.allowed.slice() : [];
    var seekMode = self.av && self.av.variable('A_ARG_TYPE_SeekMode');
    var hasSeek = self.av && self.av.hasAction('Seek') !== false;
    self.canSeekRelTime = !!hasSeek && (!seekMode || !seekMode.allowed || seekMode.allowed.indexOf('REL_TIME') >= 0);
    if (!self.rc || self.rc.hasAction('ListPresets') === false || self.rc.hasAction('SelectPreset') === false) return self;
    return self.rc
      .call('ListPresets', { InstanceID: self.instanceId })
      .then(function (out) {
        self.presets = String(out.CurrentPresetNameList || '')
          .split(',')
          .map(function (name) {
            return name.trim();
          })
          .filter(function (name) {
            return name !== '';
          });
        return self;
      })
      .catch(function () {
        return self;
      });
  });
};

Renderer.prototype.avCall = function (action, args) {
  if (!this.av) return Promise.reject(soap.UpnpError('unsupported', 'the device has no AVTransport'));
  var all = { InstanceID: this.instanceId };
  var keys = Object.keys(args || {});
  for (var i = 0; i < keys.length; i++) all[keys[i]] = args[keys[i]];
  return this.av.call(action, all);
};

Renderer.prototype.rcCall = function (action, args) {
  if (!this.rc) return Promise.reject(soap.UpnpError('unsupported', 'the device has no RenderingControl'));
  var all = { InstanceID: this.instanceId };
  var keys = Object.keys(args || {});
  for (var i = 0; i < keys.length; i++) all[keys[i]] = args[keys[i]];
  return this.rc.call(action, all);
};

function optional(service, action) {
  return !!service && service.hasAction(action) !== false;
}

/**
 * Reads the renderer: resolves with `{ transportState, status, playMode,
 * actions (CurrentTransportActions, or null), volume (0–1 or null), muted,
 * title, artist, album, albumArtUri, duration, position, uri }`. One
 * request after the other: small renderers answer one at a time. Rejects
 * when GetTransportInfo fails (the device is gone).
 */
Renderer.prototype.poll = function () {
  var self = this;
  var snapshot = {
    transportState: null,
    status: null,
    playMode: null,
    actions: null,
    volume: null,
    muted: null,
    title: '',
    artist: '',
    album: '',
    albumArtUri: '',
    duration: null,
    position: null,
    uri: '',
  };
  var steps = Promise.resolve();
  if (this.av) {
    steps = steps
      .then(function () {
        return self.avCall('GetTransportInfo');
      })
      .then(function (out) {
        snapshot.transportState = out.CurrentTransportState || null;
        snapshot.status = out.CurrentTransportStatus || null;
        if (!optional(self.av, 'GetPositionInfo')) return null;
        return self.avCall('GetPositionInfo').then(function (position) {
          var meta = [];
          try {
            meta = didl.parse(position.TrackMetaData);
          } catch (error) {
            meta = [];
          }
          var track = meta[0] || {};
          snapshot.title = track.title || track.streamContent || '';
          snapshot.artist = track.artist || '';
          snapshot.album = track.album || '';
          snapshot.albumArtUri = track.albumArtUri || '';
          snapshot.duration = didl.parseDuration(position.TrackDuration);
          snapshot.position = didl.parseDuration(position.RelTime);
          snapshot.uri = position.TrackURI || '';
        }, ignore);
      })
      .then(function () {
        if (!optional(self.av, 'GetTransportSettings')) return null;
        return self.avCall('GetTransportSettings').then(function (out) {
          snapshot.playMode = out.PlayMode || null;
        }, ignore);
      })
      .then(function () {
        if (self.av.hasAction('GetCurrentTransportActions') !== true) return null;
        return self.avCall('GetCurrentTransportActions').then(function (out) {
          var list = String(out.Actions || '')
            .split(',')
            .map(function (name) {
              return name.trim().toLowerCase();
            })
            .filter(function (name) {
              return name !== '';
            });
          snapshot.actions = list.length ? list : null;
        }, ignore);
      });
  }
  if (this.rc) {
    steps = steps
      .then(function () {
        if (!optional(self.rc, 'GetVolume')) return null;
        return self.rcCall('GetVolume', { Channel: 'Master' }).then(function (out) {
          var value = Number(out.CurrentVolume);
          if (isNaN(value)) return;
          var range = self.volumeRange;
          snapshot.volume = Math.max(0, Math.min(1, (value - range.min) / (range.max - range.min)));
        }, self.av ? ignore : null);
      })
      .then(function () {
        if (!optional(self.rc, 'GetMute')) return null;
        return self.rcCall('GetMute', { Channel: 'Master' }).then(function (out) {
          snapshot.muted = out.CurrentMute === '1' || String(out.CurrentMute).toLowerCase() === 'true';
        }, ignore);
      });
  }
  return steps.then(function () {
    self.last = snapshot;
    return snapshot;
  });
};

/** Whether a transport action is possible now: CurrentTransportActions when the device says, else the SCPD. */
Renderer.prototype.can = function (action, snapshot) {
  if (!this.av) return false;
  var current = snapshot || this.last;
  if (current && current.actions) return current.actions.indexOf(action.toLowerCase()) >= 0;
  return this.av.hasAction(action) !== false;
};

/** The supported_features of media_player for a snapshot. */
Renderer.prototype.features = function (snapshot) {
  var bits = 0;
  if (this.rc && this.rc.hasAction('SetVolume') !== false && snapshot.volume !== null) bits |= F.VOLUME_SET;
  if (this.rc && this.rc.hasAction('SetMute') !== false && snapshot.muted !== null) bits |= F.VOLUME_MUTE;
  if (this.can('Play', snapshot)) bits |= F.PLAY;
  if (this.can('Pause', snapshot)) bits |= F.PAUSE;
  if (this.can('Stop', snapshot)) bits |= F.STOP;
  if (this.av && this.av.hasAction('Previous') !== false && this.can('Previous', snapshot)) bits |= F.PREVIOUS_TRACK;
  if (this.av && this.av.hasAction('Next') !== false && this.can('Next', snapshot)) bits |= F.NEXT_TRACK;
  if (this.av && this.av.hasAction('SetAVTransportURI') !== false) bits |= F.PLAY_MEDIA;
  if (this.canSeekRelTime && this.can('Seek', snapshot)) bits |= F.SEEK;
  if (this.playModes.indexOf('SHUFFLE') >= 0 || this.playModes.indexOf('RANDOM') >= 0) bits |= F.SHUFFLE_SET;
  if (this.playModes.indexOf('REPEAT_ONE') >= 0 || this.playModes.indexOf('REPEAT_ALL') >= 0) bits |= F.REPEAT_SET;
  if (this.presets.length) bits |= F.SELECT_SOUND_MODE;
  return bits;
};

/** `{ state, attributes }` of a media_player for libs/entities. */
Renderer.prototype.entity = function (snapshot) {
  var s = snapshot || this.last || {};
  var attributes = {
    supported_features: this.features(s),
    device_class: 'speaker',
    volume_level: s.volume === null ? undefined : s.volume,
    is_volume_muted: s.muted === null ? undefined : s.muted,
    media_title: s.title || undefined,
    media_artist: s.artist || undefined,
    media_album_name: s.album || undefined,
    entity_picture: s.albumArtUri || undefined,
    media_duration: s.duration === null ? undefined : s.duration,
    media_position: s.position === null ? undefined : s.position,
    media_content_id: s.uri || undefined,
    shuffle: shuffleOf(s.playMode) === null ? undefined : shuffleOf(s.playMode),
    repeat: repeatOf(s.playMode) === null ? undefined : repeatOf(s.playMode),
    sound_mode_list: this.presets.length ? this.presets.slice() : undefined,
  };
  var state = s.transportState ? STATES[s.transportState] || 'idle' : this.av ? null : 'on';
  return { state: state, attributes: attributes };
};

Renderer.prototype.play = function () {
  return this.avCall('Play', { Speed: '1' });
};

Renderer.prototype.pause = function () {
  return this.avCall('Pause');
};

Renderer.prototype.stop = function () {
  return this.avCall('Stop');
};

Renderer.prototype.next = function () {
  return this.avCall('Next');
};

Renderer.prototype.previous = function () {
  return this.avCall('Previous');
};

/** Seek to `seconds` from the start of the track (REL_TIME). */
Renderer.prototype.seek = function (seconds) {
  return this.avCall('Seek', { Unit: 'REL_TIME', Target: didl.formatDuration(seconds) });
};

/** Volume 0–1, scaled to the device's range. */
Renderer.prototype.setVolume = function (level) {
  var range = this.volumeRange;
  var value = Math.round(range.min + Math.max(0, Math.min(1, level)) * (range.max - range.min));
  return this.rcCall('SetVolume', { Channel: 'Master', DesiredVolume: value });
};

Renderer.prototype.setMute = function (muted) {
  return this.rcCall('SetMute', { Channel: 'Master', DesiredMute: !!muted });
};

/** One step of the volume (`direction` 1 or -1), `step` 0–1 (0.05). */
Renderer.prototype.stepVolume = function (direction, step) {
  var current = this.last && this.last.volume !== null ? this.last.volume : 0;
  return this.setVolume(current + direction * (step || 0.05));
};

Renderer.prototype.selectPreset = function (name) {
  return this.rcCall('SelectPreset', { PresetName: name });
};

Renderer.prototype.setPlayMode = function (mode) {
  return this.avCall('SetPlayMode', { NewPlayMode: mode });
};

Renderer.prototype.pickPlayMode = function (table, shuffle, repeat) {
  var candidates = table[String(!!shuffle) + '/' + (repeat || 'off')] || ['NORMAL'];
  for (var i = 0; i < candidates.length; i++) {
    if (this.playModes.indexOf(candidates[i]) >= 0) return this.setPlayMode(candidates[i]);
  }
  return Promise.reject(soap.UpnpError('unsupported', 'the renderer has no play mode for this'));
};

Renderer.prototype.setShuffle = function (shuffle) {
  var mode = this.last && this.last.playMode;
  return this.pickPlayMode(SHUFFLE_MODES, shuffle, repeatOf(mode) || 'off');
};

Renderer.prototype.setRepeat = function (repeat) {
  var mode = this.last && this.last.playMode;
  return this.pickPlayMode(REPEAT_MODES, shuffleOf(mode) || false, repeat);
};

/**
 * Plays a URL: stops, sets it with DIDL-Lite metadata and plays (unless
 * `autoplay` is false). `options` are those of didl.build (`title`,
 * `mimeType`, …) and `metadata` (ready DIDL-Lite text).
 */
Renderer.prototype.playMedia = function (uri, options) {
  var self = this;
  var o = options || {};
  var meta = o.metadata || didl.build({ uri: uri, title: o.title, mimeType: o.mimeType, upnpClass: o.upnpClass, artist: o.artist, album: o.album, albumArtUri: o.albumArtUri });
  var stopped = this.can('Stop') ? this.stop().catch(ignore) : Promise.resolve();
  return stopped
    .then(function () {
      return self.avCall('SetAVTransportURI', { CurrentURI: uri, CurrentURIMetaData: meta });
    })
    .then(function () {
      if (o.autoplay === false) return null;
      return self.play().catch(function (error) {
        // 701: the renderer is still loading the URL; give it a moment.
        if (error.upnpCode !== 701) throw error;
        return delay(1000).then(function () {
          return self.play();
        });
      });
    });
};

/** The MIME types the renderer accepts (ConnectionManager GetProtocolInfo, Sink), or null. */
Renderer.prototype.sinkProtocols = function () {
  if (!this.cm) return Promise.resolve(null);
  return this.cm.call('GetProtocolInfo', {}).then(
    function (out) {
      return String(out.Sink || '')
        .split(',')
        .map(function (entry) {
          return didl.parseProtocolInfo(entry.trim());
        })
        .filter(function (info) {
          return info.contentFormat !== '';
        });
    },
    function () {
      return null;
    }
  );
};

/**
 * Carries out a call of libs/entities on this renderer: `{ service, data }`
 * of media_player. Resolves when the device took it.
 */
Renderer.prototype.handle = function (call) {
  var data = call.data || {};
  var state = this.last && STATES[this.last.transportState];
  switch (call.service) {
    case 'media_play':
      return this.play();
    case 'media_pause':
      return this.pause();
    case 'media_play_pause':
      return state === 'playing' && this.can('Pause') ? this.pause() : this.play();
    case 'media_stop':
      return this.stop();
    case 'media_next_track':
      return this.next();
    case 'media_previous_track':
      return this.previous();
    case 'media_seek':
      return this.seek(data.seek_position);
    case 'volume_set':
      return this.setVolume(data.volume_level);
    case 'volume_up':
      return this.stepVolume(1);
    case 'volume_down':
      return this.stepVolume(-1);
    case 'volume_mute':
      return this.setMute(data.is_volume_muted);
    case 'select_sound_mode':
      return this.selectPreset(data.sound_mode);
    case 'shuffle_set':
      return this.setShuffle(data.shuffle);
    case 'repeat_set':
      return this.setRepeat(data.repeat);
    case 'play_media':
      return this.playMedia(data.media_content_id, { mimeType: /\//.test(data.media_content_type || '') ? data.media_content_type : undefined });
    default:
      return Promise.reject(soap.UpnpError('unsupported', 'a DLNA renderer cannot ' + call.service));
  }
};

module.exports = {
  Renderer: Renderer,
  AV_TRANSPORT: AV_TRANSPORT,
  RENDERING_CONTROL: RENDERING_CONTROL,
  CONNECTION_MANAGER: CONNECTION_MANAGER,
  MEDIA_RENDERER: MEDIA_RENDERER,
  STATES: STATES,
  SHUFFLE_MODES: SHUFFLE_MODES,
  REPEAT_MODES: REPEAT_MODES,
  shuffleOf: shuffleOf,
  repeatOf: repeatOf,
  FEATURES: F,
};
