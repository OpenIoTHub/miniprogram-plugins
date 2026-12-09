// DIDL-Lite (UPnP ContentDirectory 4, and the metadata of AVTransport):
// reading the containers and items of a Browse result or of track metadata,
// and writing the metadata of a URL to play.

'use strict';

var xml = require('./xml.js');

var NAMESPACES =
  'xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" ' +
  'xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
  'xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" ' +
  'xmlns:dlna="urn:schemas-dlna-org:metadata-1-0/"';

var EXTENSIONS = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  wma: 'audio/x-ms-wma',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  mov: 'video/quicktime',
  ts: 'video/mp2t',
  webm: 'video/webm',
  m3u8: 'application/vnd.apple.mpegurl',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
};

/** `0:03:12.500` (or `03:12`) → seconds; null for `NOT_IMPLEMENTED`, `''` and the like. */
function parseDuration(text) {
  var match = /^\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:\.(\d+))?\s*$/.exec(String(text || ''));
  if (!match) return null;
  var seconds = (match[1] ? parseInt(match[1], 10) * 3600 : 0) + parseInt(match[2], 10) * 60 + parseInt(match[3], 10);
  if (match[4]) seconds += parseFloat('0.' + match[4]);
  return seconds;
}

/** Seconds → `H:MM:SS` (AVTransport's REL_TIME). */
function formatDuration(seconds) {
  var total = Math.max(0, Math.floor(Number(seconds) || 0));
  var h = Math.floor(total / 3600);
  var m = Math.floor((total % 3600) / 60);
  var s = total % 60;
  return h + ':' + (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
}

/** `http-get:*:audio/mpeg:DLNA.ORG_PN=MP3` → `{ protocol, network, contentFormat, additionalInfo }`. */
function parseProtocolInfo(text) {
  var parts = String(text || '').split(':');
  return {
    protocol: parts[0] || '',
    network: parts[1] || '',
    contentFormat: parts[2] || '',
    additionalInfo: parts.slice(3).join(':'),
  };
}

function readObject(node) {
  var kind = node.local === 'container' ? 'container' : 'item';
  var resources = node.all('res').map(function (res) {
    var info = parseProtocolInfo(res.attr('protocolInfo'));
    return {
      uri: res.value(),
      protocolInfo: res.attr('protocolInfo') || '',
      mimeType: info.contentFormat,
      duration: parseDuration(res.attr('duration')),
      size: res.attr('size') !== null ? Number(res.attr('size')) : null,
      resolution: res.attr('resolution') || '',
      bitrate: res.attr('bitrate') !== null ? Number(res.attr('bitrate')) : null,
    };
  });
  var artists = node.all('artist').map(function (artist) {
    return artist.value();
  });
  var art = node.child('albumArtURI');
  var childCount = node.attr('childCount');
  var item = {
    kind: kind,
    id: node.attr('id') || '',
    parentId: node.attr('parentID') || '',
    restricted: node.attr('restricted') === '1' || node.attr('restricted') === 'true',
    childCount: childCount !== null && childCount !== '' ? parseInt(childCount, 10) : null,
    title: node.value('title'),
    upnpClass: node.value('class'),
    creator: node.value('creator'),
    artist: artists[0] || node.value('creator'),
    artists: artists,
    album: node.value('album'),
    genre: node.value('genre'),
    date: node.value('date'),
    trackNumber: node.value('originalTrackNumber') ? parseInt(node.value('originalTrackNumber'), 10) : null,
    albumArtUri: art ? art.value() : '',
    streamContent: node.value('streamContent'),
    radioShowMd: node.value('radioShowMd'),
    resources: resources,
    uri: resources.length ? resources[0].uri : '',
    duration: resources.length ? resources[0].duration : null,
    desc: node.value('desc'),
    resMD: node.value('resMD'),
  };
  return item;
}

/**
 * The containers and items of a DIDL-Lite document, in order; `[]` for an
 * empty text. Each is `{ kind, id, parentId, title, upnpClass, artist,
 * album, albumArtUri, childCount, resources: [{ uri, protocolInfo,
 * mimeType, duration, size }], uri, duration, … }`.
 */
function parse(text) {
  var value = String(text || '').trim();
  if (value === '' || value === 'NOT_IMPLEMENTED') return [];
  var root = xml.parse(value);
  if (root.local !== 'DIDL-Lite') return [];
  var out = [];
  for (var i = 0; i < root.children.length; i++) {
    var node = root.children[i];
    if (node.local === 'container' || node.local === 'item') out.push(readObject(node));
  }
  return out;
}

/** The MIME type for a URL by its extension; `fallback` (or audio/mpeg) when unknown. */
function mimeOf(address, fallback) {
  var path = String(address || '').split(/[?#]/)[0];
  var dot = path.lastIndexOf('.');
  var ext = dot >= 0 ? path.slice(dot + 1).toLowerCase() : '';
  return EXTENSIONS[ext] || fallback || 'audio/mpeg';
}

/** The upnp:class for a MIME type. */
function classOf(mimeType) {
  var type = String(mimeType || '');
  if (type.indexOf('video/') === 0) return 'object.item.videoItem';
  if (type.indexOf('image/') === 0) return 'object.item.imageItem.photo';
  return 'object.item.audioItem.musicTrack';
}

/**
 * The metadata for SetAVTransportURI: one item with a `res`. `options`:
 * `uri` (required), `title`, `mimeType` (by the extension otherwise),
 * `upnpClass`, `artist`, `album`, `albumArtUri`, `duration` (seconds),
 * `protocolInfo` (`http-get:*:<mime>:*` otherwise), `id`, `parentId`.
 */
function build(options) {
  var o = options || {};
  var mime = o.mimeType || mimeOf(o.uri);
  var protocolInfo = o.protocolInfo || 'http-get:*:' + mime + ':*';
  var parts = [];
  parts.push('<dc:title>' + xml.escape(o.title || o.uri || '') + '</dc:title>');
  parts.push('<upnp:class>' + xml.escape(o.upnpClass || classOf(mime)) + '</upnp:class>');
  if (o.artist) parts.push('<upnp:artist>' + xml.escape(o.artist) + '</upnp:artist><dc:creator>' + xml.escape(o.artist) + '</dc:creator>');
  if (o.album) parts.push('<upnp:album>' + xml.escape(o.album) + '</upnp:album>');
  if (o.albumArtUri) parts.push('<upnp:albumArtURI>' + xml.escape(o.albumArtUri) + '</upnp:albumArtURI>');
  var duration = o.duration ? ' duration="' + formatDuration(o.duration) + '.000"' : '';
  parts.push('<res protocolInfo="' + xml.escape(protocolInfo) + '"' + duration + '>' + xml.escape(o.uri || '') + '</res>');
  return (
    '<DIDL-Lite ' + NAMESPACES + '>' +
    '<item id="' + xml.escape(o.id || '0') + '" parentID="' + xml.escape(o.parentId || '-1') + '" restricted="1">' +
    parts.join('') +
    '</item></DIDL-Lite>'
  );
}

module.exports = {
  parse: parse,
  build: build,
  mimeOf: mimeOf,
  classOf: classOf,
  parseDuration: parseDuration,
  formatDuration: formatDuration,
  parseProtocolInfo: parseProtocolInfo,
};
