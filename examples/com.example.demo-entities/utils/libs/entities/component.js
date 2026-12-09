// What the entity components share: the properties `entity` and `locale`,
// the view `v` built from them (views.js), and `call(service, data)`, which
// triggers the `call` event with `{ entityId, service, data }`.

'use strict';

var views = require('./views.js');

/**
 * The options of Component() for an entity component, with its own
 * `methods` and, optionally, more `lifetimes` (attached is taken).
 */
function define(methods, lifetimes) {
  var all = {
    refresh: function () {
      var entity = this.data.entity;
      this.setData({ v: entity ? views.viewOf(entity, this.data.locale) : null });
    },
    call: function (service, data) {
      var entity = this.data.entity;
      if (!entity || !this.data.v || !this.data.v.available) return;
      this.triggerEvent('call', { entityId: entity.entityId, service: service, data: data || {} });
    },
    /** A tap on an element with `data-service`. */
    onService: function (event) {
      var dataset = (event && event.currentTarget && event.currentTarget.dataset) || {};
      if (dataset.disabled === true || dataset.disabled === 'true') return;
      if (dataset.service) this.call(dataset.service);
    },
  };
  var keys = Object.keys(methods || {});
  for (var i = 0; i < keys.length; i++) all[keys[i]] = methods[keys[i]];
  var hooks = {};
  var names = Object.keys(lifetimes || {});
  for (var j = 0; j < names.length; j++) hooks[names[j]] = lifetimes[names[j]];
  hooks.attached = function () {
    this.refresh();
  };
  return {
    properties: {
      entity: { type: Object, value: null, observer: 'refresh' },
      locale: { type: String, value: 'en', observer: 'refresh' },
    },
    data: { v: null },
    lifetimes: hooks,
    methods: all,
  };
}

/** The value of a slider, switch or input event. */
function valueOf(event) {
  return event && event.detail ? event.detail.value : undefined;
}

/** The index chosen in a picker. */
function indexOf(event) {
  var value = Number(valueOf(event));
  return isNaN(value) ? 0 : value;
}

module.exports = {
  define: define,
  valueOf: valueOf,
  indexOf: indexOf,
};
