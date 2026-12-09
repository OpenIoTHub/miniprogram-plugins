// libs/entities: entities after Home Assistant's platforms, a store for them
// and WXML components that show and control them. API and the entity format:
// docs/LIBS.md.
//
// A protocol library adds entities to a store and pushes their changes; the
// page binds the store to the entity-list component (attach) and passes the
// component's calls back (handleCall), which reach the protocol library
// through store.handle().

'use strict';

var domains = require('./domains.js');
var store = require('./store.js');
var page = require('./page.js');
var views = require('./views.js');
var texts = require('./texts.js');

/** `text` as the object part of an entity id: lower case, letters, digits and "_". */
function slug(text) {
  var value = String(text === undefined || text === null ? '' : text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return value || 'entity';
}

/** Feature bits by platform: FEATURES.light.EFFECT, FEATURES.cover.SET_POSITION, … */
var FEATURES = {};
Object.keys(domains.DOMAINS).forEach(function (domain) {
  FEATURES[domain] = domains.DOMAINS[domain].features;
});

/**
 * Adds a platform that this library does not have, from a file of its own:
 * `platform` is `{ features, states, services, view }` in the shape of
 * domains.js (a field check is `function (value, name, entity)` returning a
 * problem or null) and `view(entity, locale)` builds what its component shows.
 */
function register(domain, platform) {
  var settings = platform || {};
  if (typeof domain !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/.test(domain)) {
    throw domains.EntityError('bad_request', 'a platform name is lower case letters, digits and "_"');
  }
  if (Object.prototype.hasOwnProperty.call(domains.DOMAINS, domain)) {
    throw domains.EntityError('bad_request', domain + ' is already a platform');
  }
  domains.DOMAINS[domain] = {
    features: settings.features || {},
    states: settings.states || null,
    services: settings.services || {},
  };
  FEATURES[domain] = domains.DOMAINS[domain].features;
  if (typeof settings.view === 'function') views.VIEWS[domain] = settings.view;
  return domains.DOMAINS[domain];
}

module.exports = {
  register: register,
  createStore: store.createStore,
  Store: store.Store,
  attach: page.attach,
  handleCall: page.handleCall,
  DOMAINS: domains.DOMAINS,
  FEATURES: FEATURES,
  checkCall: domains.checkCall,
  predict: domains.predict,
  supports: domains.supports,
  viewOf: views.viewOf,
  localize: texts.pick,
  slug: slug,
  colors: {
    hsToRgb: views.hsToRgb,
    rgbToHs: views.rgbToHs,
    kelvinToRgb: views.kelvinToRgb,
  },
  EntityError: domains.EntityError,
};
