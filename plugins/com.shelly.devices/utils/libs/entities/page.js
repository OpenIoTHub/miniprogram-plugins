// Binds a store to a page: keeps `groups` in the page's data for the
// entity-list component, sending only the entities that changed, and turns
// the component's `call` events into store calls.

'use strict';

var texts = require('./texts.js');

function copy(entity) {
  var out = {};
  var keys = Object.keys(entity);
  for (var i = 0; i < keys.length; i++) out[keys[i]] = entity[keys[i]];
  return out;
}

function subtitleOf(device, locale) {
  if (!device) return '';
  var parts = [];
  if (device.room) parts.push(texts.pick(device.room, locale));
  var model = [device.manufacturer, device.model]
    .filter(function (part) {
      return typeof part === 'string' && part !== '';
    })
    .join(' ');
  if (model) parts.push(model);
  return parts.join(' · ');
}

/**
 * Keeps `page.data[field]` (default `groups`) equal to the store's groups:
 * `[{ key, title, subtitle, entities }]`. Changes are gathered for `delay`
 * ms (default 16) and sent with one setData; a change to entities only
 * sends those entities. `options.locale` names the language of the titles.
 * Returns `{ detach(), refresh(), setLocale(locale) }`.
 */
function attach(page, store, options) {
  var settings = options || {};
  var field = settings.field || 'groups';
  var locale = settings.locale || 'en';
  var delay = settings.delay === undefined ? 16 : settings.delay;
  var paths = {};
  var layout = '';
  var dirty = {};
  var full = false;
  var timer = null;

  function build() {
    var groups = store.groups();
    var single = groups.length === 1 && groups[0].device === null;
    var out = [];
    var keys = [];
    paths = {};
    for (var g = 0; g < groups.length; g++) {
      var group = groups[g];
      var device = group.device;
      var title = device ? texts.pick(device.name, locale) || device.deviceId : single ? '' : texts.word('other', locale);
      var entities = [];
      for (var i = 0; i < group.entities.length; i++) {
        var entity = group.entities[i];
        entities.push(copy(entity));
        paths[entity.entityId] = field + '[' + g + '].entities[' + i + ']';
        keys.push(entity.entityId);
      }
      out.push({ key: device ? device.deviceId : '', title: title, subtitle: subtitleOf(device, locale), entities: entities });
      keys.push('|' + (device ? device.deviceId : '') + '|' + title + '|' + subtitleOf(device, locale));
    }
    return { groups: out, layout: keys.join('\n') };
  }

  function flush() {
    timer = null;
    var patch = {};
    var built = full ? null : build();
    if (full || built.layout !== layout) {
      built = built || build();
      layout = built.layout;
      patch[field] = built.groups;
    } else {
      var ids = Object.keys(dirty);
      for (var i = 0; i < ids.length; i++) {
        var entity = store.get(ids[i]);
        if (entity && paths[ids[i]]) patch[paths[ids[i]]] = copy(entity);
      }
    }
    dirty = {};
    full = false;
    if (Object.keys(patch).length > 0) page.setData(patch);
  }

  function schedule() {
    if (timer !== null) return;
    timer = setTimeout(flush, delay);
  }

  var unsubscribe = store.subscribe(function (event) {
    if (event.type === 'update' && event.entityId) dirty[event.entityId] = true;
    else full = true;
    schedule();
  });

  var initial = build();
  layout = initial.layout;
  var first = {};
  first[field] = initial.groups;
  page.setData(first);

  return {
    detach: function () {
      unsubscribe();
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
    refresh: function () {
      full = true;
      if (timer !== null) clearTimeout(timer);
      flush();
    },
    setLocale: function (value) {
      locale = value || 'en';
      full = true;
      schedule();
    },
  };
}

/**
 * Carries out the `call` event of an entity component (or of entity-list):
 * `bindcall="onEntityCall"` and `onEntityCall(event) { entities.handleCall(store, event) }`.
 * Returns the store's promise.
 */
function handleCall(store, event) {
  var detail = (event && event.detail) || {};
  return store.call(detail.entityId, detail.service, detail.data || {});
}

module.exports = {
  attach: attach,
  handleCall: handleCall,
};
