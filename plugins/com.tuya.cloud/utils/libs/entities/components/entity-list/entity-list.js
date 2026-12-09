'use strict';

var texts = require('../../texts.js');

// The entities of a page grouped by device: `groups` as attach() of page.js
// keeps them, `locale` for the texts, `empty` for the text without entities.
// Re-triggers the `call` event of every entity component.
Component({
  properties: {
    groups: { type: Array, value: [] },
    locale: { type: String, value: 'en', observer: 'refresh' },
    empty: { type: String, value: '', observer: 'refresh' },
  },
  data: { emptyText: '' },
  lifetimes: {
    attached: function () {
      this.refresh();
    },
  },
  methods: {
    refresh: function () {
      this.setData({ emptyText: this.data.empty || texts.word('empty', this.data.locale) });
    },
    onCall: function (event) {
      this.triggerEvent('call', event.detail);
    },
  },
});
