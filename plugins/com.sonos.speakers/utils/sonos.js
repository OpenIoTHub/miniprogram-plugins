// The Sonos household over UPnP on port 1400, after Home Assistant's sonos
// integration (soco 0.32.5): the zone group topology, one media_player per
// visible speaker with the transport of its group's coordinator, grouping as
// a select, bass, treble and loudness, and the Sonos favorites as sources.
// Sonos pushes changes with GENA; a mini program cannot receive them, so the
// household is polled.

'use strict';

var upnp = require('./libs/protocols/upnp/index.js');
var entities = require('./libs/entities/index.js');

var PORT = 1400;
var POLL_MS = 4000;
var TOPOLOGY_EVERY = 8;
var EQ_EVERY = 4;
var FAVORITES_EVERY = 75;

var SERVICES = {
  avt: ['urn:schemas-upnp-org:service:AVTransport:1', '/MediaRenderer/AVTransport/Control'],
  rc: ['urn:schemas-upnp-org:service:RenderingControl:1', '/MediaRenderer/RenderingControl/Control'],
  zgt: ['urn:schemas-upnp-org:service:ZoneGroupTopology:1', '/ZoneGroupTopology/Control'],
  cd: ['urn:schemas-upnp-org:service:ContentDirectory:1', '/MediaServer/ContentDirectory/Control'],
};

/** Sonos's PlayMode ↔ (shuffle, repeat), as soco names them. */
var PLAY_MODES = {
  NORMAL: [false, 'off'],
  REPEAT_ALL: [false, 'all'],
  REPEAT_ONE: [false, 'one'],
  SHUFFLE_NOREPEAT: [true, 'off'],
  SHUFFLE: [true, 'all'],
  SHUFFLE_REPEAT_ONE: [true, 'one'],
};

var STATES = { PLAYING: 'playing', TRANSITIONING: 'playing', PAUSED_PLAYBACK: 'paused', STOPPED: 'idle' };

var MP = entities.FEATURES.media_player;
var FEATURES =
  MP.PAUSE | MP.SEEK | MP.VOLUME_SET | MP.VOLUME_MUTE | MP.PREVIOUS_TRACK | MP.NEXT_TRACK | MP.PLAY_MEDIA |
  MP.VOLUME_STEP | MP.STOP | MP.CLEAR_PLAYLIST | MP.PLAY | MP.SHUFFLE_SET | MP.REPEAT_SET | MP.GROUPING;

var LINE_IN = 'Line-in';
var TV = 'TV';

function playModeOf(shuffle, repeat) {
  var names = Object.keys(PLAY_MODES);
  for (var i = 0; i < names.length; i++) {
    if (PLAY_MODES[names[i]][0] === !!shuffle && PLAY_MODES[names[i]][1] === repeat) return names[i];
  }
  return 'NORMAL';
}

function ignore() {
  return null;
}

/** The ZoneGroupState document (the escaped XML of GetZoneGroupState) as groups of members. */
function parseTopology(text) {
  var root = upnp.xml.parse(text);
  return root.find('ZoneGroup').map(function (group) {
    return {
      id: group.attr('ID') || '',
      coordinator: group.attr('Coordinator') || '',
      members: group.all('ZoneGroupMember').map(function (member) {
        var location = upnp.url.parse(member.attr('Location'));
        return {
          uuid: member.attr('UUID') || '',
          name: member.attr('ZoneName') || '',
          location: member.attr('Location') || '',
          host: location ? location.host : '',
          port: location ? location.port : PORT,
          invisible: member.attr('Invisible') === '1',
          bridge: member.attr('IsZoneBridge') === '1',
        };
      }),
    };
  });
}

/** Whether a favorite plays through the queue (a playlist, an album) rather than as a stream. */
function isContainer(favorite) {
  if (/^x-rincon-cpcontainer:|^file:\/\/\/jffs\/settings\/savedqueues/.test(favorite.uri)) return true;
  var meta = [];
  try {
    meta = upnp.didl.parse(favorite.resMD);
  } catch (error) {
    meta = [];
  }
  return !!meta[0] && (meta[0].kind === 'container' || /container/.test(meta[0].upnpClass));
}

/**
 * `options`: `client` (net.create(link)), `reach` (upnp.context.fromContext(…).reach),
 * `host` (the address of the speaker the mini program was opened for), `store`
 * (entities), `texts` ({ standalone }), `onError(error)`.
 */
function Household(options) {
  this.client = options.client;
  this.reach = options.reach;
  this.host = options.host;
  this.store = options.store;
  this.texts = options.texts || { standalone: 'Not grouped' };
  this.onError = options.onError || function () {};
  this.speakers = {};
  this.groups = [];
  this.favorites = [];
  this.round = 0;
  this.entityMap = {};
  this.poller = null;
}

Household.prototype.speaker = function (member) {
  var existing = this.speakers[member.uuid];
  if (existing) {
    existing.name = member.name || existing.name;
    if (member.host && member.host !== existing.host) {
      existing.host = member.host;
      existing.device = this.deviceAt(member.host, member.port);
      existing.services = null;
    }
    return existing;
  }
  var slug = entities.slug(member.uuid);
  var speaker = {
    uuid: member.uuid,
    name: member.name,
    host: member.host,
    port: member.port,
    device: this.deviceAt(member.host, member.port),
    services: null,
    model: '',
    sources: [],
    ids: {
      player: 'media_player.sonos_' + slug,
      group: 'select.sonos_' + slug + '_group',
      bass: 'number.sonos_' + slug + '_bass',
      treble: 'number.sonos_' + slug + '_treble',
      loudness: 'switch.sonos_' + slug + '_loudness',
    },
    snapshot: {},
    added: false,
  };
  this.speakers[member.uuid] = speaker;
  return speaker;
};

Household.prototype.deviceAt = function (host, port) {
  return new upnp.Device({
    client: this.client,
    base: upnp.url.format({ scheme: 'http', host: host, port: port || PORT, path: '/' }),
    reach: this.reach,
  });
};

Household.prototype.service = function (speaker, name) {
  if (!speaker.services) speaker.services = {};
  if (!speaker.services[name]) speaker.services[name] = speaker.device.serviceAt(SERVICES[name][0], SERVICES[name][1]);
  return speaker.services[name];
};

Household.prototype.call = function (speaker, name, action, args) {
  var all = name === 'zgt' || name === 'cd' ? {} : { InstanceID: 0 };
  var keys = Object.keys(args || {});
  for (var i = 0; i < keys.length; i++) all[keys[i]] = args[keys[i]];
  return this.service(speaker, name).call(action, all);
};

Household.prototype.coordinatorOf = function (speaker) {
  for (var i = 0; i < this.groups.length; i++) {
    var group = this.groups[i];
    for (var j = 0; j < group.members.length; j++) {
      if (group.members[j].uuid === speaker.uuid) return this.speakers[group.coordinator] || speaker;
    }
  }
  return speaker;
};

Household.prototype.visible = function () {
  var self = this;
  var out = [];
  this.groups.forEach(function (group) {
    group.members.forEach(function (member) {
      if (!member.invisible && !member.bridge && self.speakers[member.uuid]) out.push(self.speakers[member.uuid]);
    });
  });
  return out;
};

/** Reads the topology from the speaker that was opened (or any known one). */
Household.prototype.topology = function () {
  var self = this;
  var known = Object.keys(this.speakers);
  var first = known.length ? this.speakers[known[0]] : null;
  if (!this.anchor) this.anchor = { uuid: '', host: this.host, port: PORT, device: this.deviceAt(this.host, PORT), services: null };
  return this.call(this.anchor, 'zgt', 'GetZoneGroupState')
    .catch(function (error) {
      if (!first) throw error;
      return self.call(first, 'zgt', 'GetZoneGroupState');
    })
    .then(function (out) {
      self.groups = parseTopology(out.ZoneGroupState || '');
      self.groups.forEach(function (group) {
        group.members.forEach(function (member) {
          if (member.uuid && member.host) self.speaker(member);
        });
      });
      self.visible().forEach(function (speaker) {
        self.describe(speaker);
      });
    });
};

/** The model and the inputs of a speaker, from its description (once). */
Household.prototype.describe = function (speaker) {
  var self = this;
  if (speaker.described) return;
  speaker.described = true;
  var device = new upnp.Device({
    client: this.client,
    location: upnp.url.format({ scheme: 'http', host: speaker.host, port: speaker.port, path: '/xml/device_description.xml' }),
    reach: this.reach,
  });
  device
    .load()
    .then(function () {
      var info = device.info();
      speaker.model = info.modelName || info.modelNumber || '';
      speaker.sources = [];
      if (device.service('urn:schemas-upnp-org:service:AudioIn:1')) speaker.sources.push(LINE_IN);
      if (device.service('urn:schemas-upnp-org:service:HTControl:1')) speaker.sources.push(TV);
      self.store.setDevice({ deviceId: speaker.uuid, name: speaker.name, manufacturer: 'Sonos', model: speaker.model });
    })
    .catch(function () {
      speaker.described = false;
    });
};

/** The Sonos favorites (ContentDirectory FV:2). */
Household.prototype.loadFavorites = function () {
  var self = this;
  var speakers = this.visible();
  if (!speakers.length) return Promise.resolve();
  return this.call(speakers[0], 'cd', 'Browse', {
    ObjectID: 'FV:2',
    BrowseFlag: 'BrowseDirectChildren',
    Filter: 'dc:title,res,dc:creator,upnp:artist,upnp:album,upnp:albumArtURI',
    StartingIndex: 0,
    RequestedCount: 100,
    SortCriteria: '',
  }).then(function (out) {
    self.favorites = upnp.didl.parse(out.Result).filter(function (item) {
      return item.title && item.uri;
    });
  }, ignore);
};

Household.prototype.sourceList = function (speaker) {
  return this.favorites
    .map(function (favorite) {
      return favorite.title;
    })
    .concat(speaker.sources);
};

/** Reads one speaker (volume, EQ) and its coordinator's transport. */
Household.prototype.pollSpeaker = function (speaker, withEq) {
  var self = this;
  var coordinator = this.coordinatorOf(speaker);
  var s = {};
  var steps = this.call(speaker, 'rc', 'GetVolume', { Channel: 'Master' })
    .then(function (out) {
      s.volume = Math.max(0, Math.min(100, Number(out.CurrentVolume) || 0)) / 100;
      return self.call(speaker, 'rc', 'GetMute', { Channel: 'Master' });
    })
    .then(function (out) {
      s.muted = out.CurrentMute === '1';
    });
  if (withEq) {
    steps = steps
      .then(function () {
        return self.call(speaker, 'rc', 'GetBass').then(function (out) {
          s.bass = Number(out.CurrentBass);
        }, ignore);
      })
      .then(function () {
        return self.call(speaker, 'rc', 'GetTreble').then(function (out) {
          s.treble = Number(out.CurrentTreble);
        }, ignore);
      })
      .then(function () {
        return self.call(speaker, 'rc', 'GetLoudness', { Channel: 'Master' }).then(function (out) {
          s.loudness = out.CurrentLoudness === '1';
        }, ignore);
      });
  }
  if (coordinator.transport && coordinator.transportRound === this.round) {
    s.transport = coordinator.transport;
  } else {
    steps = steps.then(function () {
      return self.pollTransport(coordinator).then(function (transport) {
        s.transport = transport;
      });
    });
  }
  return steps.then(function () {
    var previous = speaker.snapshot || {};
    if (!withEq) {
      s.bass = previous.bass;
      s.treble = previous.treble;
      s.loudness = previous.loudness;
    }
    speaker.snapshot = s;
    speaker.coordinator = coordinator.uuid;
    self.publish(speaker);
  });
};

Household.prototype.pollTransport = function (coordinator) {
  var self = this;
  var t = { state: 'STOPPED', playMode: 'NORMAL', title: '', artist: '', album: '', duration: null, position: null, uri: '', station: '' };
  return this.call(coordinator, 'avt', 'GetTransportInfo')
    .then(function (out) {
      t.state = out.CurrentTransportState || 'STOPPED';
      return self.call(coordinator, 'avt', 'GetTransportSettings');
    })
    .then(function (out) {
      t.playMode = out.PlayMode || 'NORMAL';
      return self.call(coordinator, 'avt', 'GetMediaInfo');
    })
    .then(function (out) {
      t.uri = out.CurrentURI || '';
      var meta = [];
      try {
        meta = upnp.didl.parse(out.CurrentURIMetaData);
      } catch (error) {
        meta = [];
      }
      t.station = meta[0] ? meta[0].title : '';
      return self.call(coordinator, 'avt', 'GetPositionInfo');
    })
    .then(function (out) {
      var track = {};
      try {
        track = upnp.didl.parse(out.TrackMetaData)[0] || {};
      } catch (error) {
        track = {};
      }
      if (track.streamContent) {
        t.title = track.streamContent;
        t.artist = t.station;
      } else {
        t.title = track.title || t.station;
        t.artist = track.artist || '';
      }
      t.album = track.album || '';
      t.duration = upnp.didl.parseDuration(out.TrackDuration);
      t.position = upnp.didl.parseDuration(out.RelTime);
      if (/^x-rincon-stream:/.test(t.uri)) t.title = LINE_IN;
      if (/^x-sonos-htastream:/.test(t.uri)) t.title = TV;
      coordinator.transport = t;
      coordinator.transportRound = self.round;
      return t;
    });
};

Household.prototype.currentSource = function (speaker, transport) {
  if (!transport) return undefined;
  if (/^x-rincon-stream:/.test(transport.uri)) return LINE_IN;
  if (/^x-sonos-htastream:/.test(transport.uri)) return TV;
  for (var i = 0; i < this.favorites.length; i++) {
    if (this.favorites[i].uri === transport.uri || (transport.station && this.favorites[i].title === transport.station)) {
      return this.favorites[i].title;
    }
  }
  return undefined;
};

/** Writes a speaker's entities into the store. */
Household.prototype.publish = function (speaker) {
  var self = this;
  var store = this.store;
  var s = speaker.snapshot;
  var t = s.transport || {};
  var mode = PLAY_MODES[t.playMode] || PLAY_MODES.NORMAL;
  var sources = this.sourceList(speaker);
  var members = [];
  this.groups.forEach(function (group) {
    if (group.coordinator !== speaker.coordinator) return;
    group.members.forEach(function (member) {
      var other = self.speakers[member.uuid];
      if (other && !member.invisible) members.push(other.ids.player);
    });
  });
  var coordinators = this.visible().filter(function (other) {
    return other.uuid !== speaker.uuid && self.coordinatorOf(other) === other;
  });
  var coordinator = this.speakers[speaker.coordinator];
  var groupOptions = [this.texts.standalone].concat(
    coordinators.map(function (other) {
      return other.name;
    })
  );
  var groupState = coordinator && coordinator !== speaker ? coordinator.name : this.texts.standalone;
  if (groupOptions.indexOf(groupState) < 0) groupOptions.push(groupState);

  if (!speaker.added) {
    speaker.added = true;
    store.setDevice({ deviceId: speaker.uuid, name: speaker.name, manufacturer: 'Sonos', model: speaker.model });
    store.add({ entityId: speaker.ids.player, deviceId: speaker.uuid, name: speaker.name, state: null, attributes: {} });
    store.add({ entityId: speaker.ids.group, deviceId: speaker.uuid, name: { en: 'Group with', zh: '编组到' }, state: null, attributes: { options: [] } });
    store.add({
      entityId: speaker.ids.bass,
      deviceId: speaker.uuid,
      name: { en: 'Bass', zh: '低音' },
      state: null,
      attributes: { min: -10, max: 10, step: 1, mode: 'slider' },
    });
    store.add({
      entityId: speaker.ids.treble,
      deviceId: speaker.uuid,
      name: { en: 'Treble', zh: '高音' },
      state: null,
      attributes: { min: -10, max: 10, step: 1, mode: 'slider' },
    });
    store.add({ entityId: speaker.ids.loudness, deviceId: speaker.uuid, name: { en: 'Loudness', zh: '响度' }, state: null, attributes: {} });
    Object.keys(speaker.ids).forEach(function (kind) {
      self.entityMap[speaker.ids[kind]] = { uuid: speaker.uuid, kind: kind };
    });
  }
  store.update({
    entityId: speaker.ids.player,
    state: STATES[t.state] || 'idle',
    available: true,
    attributes: {
      supported_features: FEATURES | (sources.length ? MP.SELECT_SOURCE : 0),
      device_class: 'speaker',
      volume_level: s.volume,
      is_volume_muted: s.muted,
      media_title: t.title || undefined,
      media_artist: t.artist || undefined,
      media_album_name: t.album || undefined,
      media_duration: t.duration === null ? undefined : t.duration,
      media_position: t.position === null ? undefined : t.position,
      media_content_id: t.uri || undefined,
      shuffle: mode[0],
      repeat: mode[1],
      source_list: sources.length ? sources : undefined,
      source: this.currentSource(speaker, t),
      group_members: members,
    },
  });
  store.update({ entityId: speaker.ids.group, state: groupState, attributes: { options: groupOptions }, available: true });
  if (typeof s.bass === 'number' && !isNaN(s.bass)) store.update({ entityId: speaker.ids.bass, state: s.bass, available: true });
  if (typeof s.treble === 'number' && !isNaN(s.treble)) store.update({ entityId: speaker.ids.treble, state: s.treble, available: true });
  if (typeof s.loudness === 'boolean') store.update({ entityId: speaker.ids.loudness, state: s.loudness ? 'on' : 'off', available: true });
};

/** One round: the topology now and then, then every visible speaker. */
Household.prototype.poll = function () {
  var self = this;
  var round = this.round++;
  var steps = round % TOPOLOGY_EVERY === 0 || !this.groups.length ? this.topology() : Promise.resolve();
  if (round % FAVORITES_EVERY === 0) {
    steps = steps.then(function () {
      return self.loadFavorites();
    });
  }
  return steps.then(function () {
    var withEq = round % EQ_EVERY === 0;
    var speakers = self.visible();
    var failures = 0;
    return speakers
      .reduce(function (chain, speaker) {
        return chain.then(function () {
          return self.pollSpeaker(speaker, withEq).catch(function (error) {
            failures++;
            self.store.setAvailable(false, speaker.uuid);
            self.onError(error, speaker);
          });
        });
      }, Promise.resolve())
      .then(function () {
        if (speakers.length && failures === speakers.length) throw new Error('no Sonos speaker answers');
      });
  });
};

Household.prototype.start = function () {
  var self = this;
  this.poller = new upnp.Poller(
    function () {
      return self.poll();
    },
    { interval: POLL_MS, onError: this.onError }
  ).start();
  return this;
};

Household.prototype.refresh = function () {
  if (this.poller) this.poller.now();
};

Household.prototype.stop = function () {
  if (this.poller) this.poller.stop();
};

Household.prototype.playFavorite = function (coordinator, speaker, favorite) {
  var self = this;
  if (isContainer(favorite)) {
    return this.call(coordinator, 'avt', 'RemoveAllTracksFromQueue')
      .then(function () {
        return self.call(coordinator, 'avt', 'AddURIToQueue', {
          EnqueuedURI: favorite.uri,
          EnqueuedURIMetaData: favorite.resMD,
          DesiredFirstTrackNumberEnqueued: 0,
          EnqueueAsNext: 0,
        });
      })
      .then(function () {
        return self.call(coordinator, 'avt', 'SetAVTransportURI', { CurrentURI: 'x-rincon-queue:' + coordinator.uuid + '#0', CurrentURIMetaData: '' });
      })
      .then(function () {
        return self.call(coordinator, 'avt', 'Play', { Speed: '1' });
      });
  }
  return this.call(coordinator, 'avt', 'SetAVTransportURI', { CurrentURI: favorite.uri, CurrentURIMetaData: favorite.resMD }).then(function () {
    return self.call(coordinator, 'avt', 'Play', { Speed: '1' });
  });
};

Household.prototype.selectSource = function (speaker, coordinator, source) {
  var self = this;
  if (source === LINE_IN) {
    return this.call(coordinator, 'avt', 'SetAVTransportURI', { CurrentURI: 'x-rincon-stream:' + speaker.uuid, CurrentURIMetaData: '' }).then(function () {
      return self.call(coordinator, 'avt', 'Play', { Speed: '1' });
    });
  }
  if (source === TV) {
    return this.call(coordinator, 'avt', 'SetAVTransportURI', { CurrentURI: 'x-sonos-htastream:' + speaker.uuid + ':spdif', CurrentURIMetaData: '' });
  }
  for (var i = 0; i < this.favorites.length; i++) {
    if (this.favorites[i].title === source) return this.playFavorite(coordinator, speaker, this.favorites[i]);
  }
  return Promise.reject(new Error('no such source: ' + source));
};

Household.prototype.group = function (speaker, option) {
  if (option === this.texts.standalone) return this.call(speaker, 'avt', 'BecomeCoordinatorOfStandaloneGroup');
  var target = this.visible().filter(function (other) {
    return other.name === option && other.uuid !== speaker.uuid;
  })[0];
  if (!target) return Promise.reject(new Error('no such speaker: ' + option));
  var leader = this.coordinatorOf(target);
  return this.call(speaker, 'avt', 'SetAVTransportURI', { CurrentURI: 'x-rincon:' + leader.uuid, CurrentURIMetaData: '' });
};

/** Carries out a call of libs/entities. */
Household.prototype.handle = function (call) {
  var self = this;
  var entry = this.entityMap[call.entityId];
  if (!entry) return Promise.reject(new Error('not a Sonos entity: ' + call.entityId));
  var speaker = this.speakers[entry.uuid];
  var coordinator = this.coordinatorOf(speaker);
  var data = call.data || {};
  var done;
  if (entry.kind === 'group') done = this.group(speaker, data.option);
  else if (entry.kind === 'bass') done = this.call(speaker, 'rc', 'SetBass', { DesiredBass: Math.round(data.value) });
  else if (entry.kind === 'treble') done = this.call(speaker, 'rc', 'SetTreble', { DesiredTreble: Math.round(data.value) });
  else if (entry.kind === 'loudness') {
    var on = call.service === 'turn_on' || (call.service === 'toggle' && call.entity.state !== 'on');
    done = this.call(speaker, 'rc', 'SetLoudness', { Channel: 'Master', DesiredLoudness: on });
  } else {
    var t = (coordinator.transport || {});
    var mode = PLAY_MODES[t.playMode] || PLAY_MODES.NORMAL;
    var volume = speaker.snapshot && typeof speaker.snapshot.volume === 'number' ? speaker.snapshot.volume : 0;
    switch (call.service) {
      case 'media_play':
        done = this.call(coordinator, 'avt', 'Play', { Speed: '1' });
        break;
      case 'media_pause':
        done = this.call(coordinator, 'avt', 'Pause');
        break;
      case 'media_play_pause':
        done = STATES[t.state] === 'playing' ? this.call(coordinator, 'avt', 'Pause') : this.call(coordinator, 'avt', 'Play', { Speed: '1' });
        break;
      case 'media_stop':
        done = this.call(coordinator, 'avt', 'Stop');
        break;
      case 'media_next_track':
        done = this.call(coordinator, 'avt', 'Next');
        break;
      case 'media_previous_track':
        done = this.call(coordinator, 'avt', 'Previous');
        break;
      case 'media_seek':
        done = this.call(coordinator, 'avt', 'Seek', { Unit: 'REL_TIME', Target: upnp.didl.formatDuration(data.seek_position) });
        break;
      case 'volume_set':
        done = this.call(speaker, 'rc', 'SetVolume', {
          Channel: 'Master',
          DesiredVolume: Math.max(0, Math.min(100, Math.round(data.volume_level * 100))),
        });
        break;
      case 'volume_up':
      case 'volume_down':
        done = this.call(speaker, 'rc', 'SetVolume', {
          Channel: 'Master',
          DesiredVolume: Math.max(0, Math.min(100, Math.round(volume * 100) + (call.service === 'volume_up' ? 2 : -2))),
        });
        break;
      case 'volume_mute':
        done = this.call(speaker, 'rc', 'SetMute', { Channel: 'Master', DesiredMute: !!data.is_volume_muted });
        break;
      case 'shuffle_set':
        done = this.call(coordinator, 'avt', 'SetPlayMode', { NewPlayMode: playModeOf(data.shuffle, mode[1]) });
        break;
      case 'repeat_set':
        done = this.call(coordinator, 'avt', 'SetPlayMode', { NewPlayMode: playModeOf(mode[0], data.repeat) });
        break;
      case 'select_source':
        done = this.selectSource(speaker, coordinator, data.source);
        break;
      case 'clear_playlist':
        done = this.call(coordinator, 'avt', 'RemoveAllTracksFromQueue');
        break;
      case 'play_media':
        done = this.call(coordinator, 'avt', 'SetAVTransportURI', {
          CurrentURI: data.media_content_id,
          CurrentURIMetaData: upnp.didl.build({ uri: data.media_content_id }),
        }).then(function () {
          return self.call(coordinator, 'avt', 'Play', { Speed: '1' });
        });
        break;
      case 'join': {
        var ids = Array.isArray(data.group_members) ? data.group_members : [];
        done = ids.reduce(function (chain, memberId) {
          var mEntry = self.entityMap[memberId];
          var member = mEntry ? self.speakers[mEntry.uuid] : null;
          if (!member || member.uuid === speaker.uuid) return chain;
          return chain.then(function () {
            return self.call(member, 'avt', 'SetAVTransportURI', { CurrentURI: 'x-rincon:' + speaker.uuid, CurrentURIMetaData: '' });
          });
        }, Promise.resolve());
        break;
      }
      case 'unjoin':
        done = this.call(speaker, 'avt', 'BecomeCoordinatorOfStandaloneGroup');
        break;
      default:
        done = Promise.reject(new Error('Sonos cannot ' + call.service));
    }
  }
  return done.then(function () {
    self.refresh();
  });
};

module.exports = {
  Household: Household,
  parseTopology: parseTopology,
  playModeOf: playModeOf,
  isContainer: isContainer,
  PLAY_MODES: PLAY_MODES,
  PORT: PORT,
};
