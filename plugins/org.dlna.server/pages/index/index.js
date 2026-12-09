const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const net = require('../../utils/libs/net/index.js');
const upnp = require('../../utils/libs/protocols/upnp/index.js');
const locate = require('../../utils/locate.js');

const PAGE = 100;

const texts = {
  loading: { en: 'Reading the server…', zh: '正在读取服务器…' },
  unreachable: { en: 'The server does not answer: {message}', zh: '服务器没有响应：{message}' },
  notServer: { en: 'This device is not a DLNA media server.', zh: '这台设备不是 DLNA 媒体服务器。' },
  root: { en: 'Library', zh: '媒体库' },
  up: { en: 'Back', zh: '返回' },
  more: { en: 'More ({shown} of {total})', zh: '更多（{shown} / {total}）' },
  empty: { en: 'Nothing here', zh: '这里是空的' },
  copy: { en: 'Copy link', zh: '复制链接' },
  copied: { en: 'Link copied', zh: '链接已复制' },
  playOn: { en: 'Play on…', zh: '在…上播放' },
  searching: { en: 'Looking for renderers…', zh: '正在查找渲染器…' },
  noRenderers: { en: 'No DLNA renderer answered on this network.', zh: '这个网络里没有 DLNA 渲染器应答。' },
  noSearch: {
    en: 'Finding renderers needs a gateway that can send multicast.',
    zh: '查找渲染器需要能发组播的网关。',
  },
  playing: { en: 'Playing on {name}', zh: '正在 {name} 上播放' },
  search: { en: 'Search titles', zh: '搜索标题' },
  remember: { en: 'Add to my devices', zh: '添加到我的设备' },
  remembered: { en: 'In my devices', zh: '已在我的设备中' },
  added: { en: 'Added', zh: '已添加' },
};
const t = (key, values = {}) =>
  oih.localize(texts[key]).replace(/\{(\w+)\}/g, (match, name) => (values[name] === undefined ? match : values[name]));

function sizeText(bytes) {
  if (typeof bytes !== 'number' || isNaN(bytes)) return '';
  if (bytes >= 1073741824) return (bytes / 1073741824).toFixed(1) + ' GB';
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + ' MB';
  return Math.round(bytes / 1024) + ' KB';
}

function rowOf(item, index) {
  const parts = [];
  if (item.artist) parts.push(item.artist);
  if (item.album) parts.push(item.album);
  if (typeof item.duration === 'number') parts.push(upnp.didl.formatDuration(item.duration));
  const resource = item.resources[0];
  if (resource && resource.size) parts.push(sizeText(resource.size));
  if (item.kind === 'container' && typeof item.childCount === 'number') parts.push(String(item.childCount));
  return {
    index,
    container: item.kind === 'container',
    icon: item.kind === 'container' ? '📁' : /video/.test(item.upnpClass) ? '🎬' : /image/.test(item.upnpClass) ? '🖼' : '🎵',
    title: item.title || item.id,
    subtitle: parts.join(' · '),
    playable: item.kind === 'item' && !!item.uri,
  };
}

Page({
  data: {
    error: '',
    loading: true,
    style: '',
    here: '',
    deep: false,
    rows: [],
    more: '',
    selected: -1,
    renderers: [],
    searching: false,
    query: '',
    canSearch: false,
    canRemember: false,
    remembered: false,
    t: {},
  },

  onLoad(query) {
    oih
      .ready(query)
      .then(() => this.start())
      .catch((error) => this.setData({ loading: false, error: error.message }));
  },

  onUnload() {
    this.closed = true;
    if (this.client) this.client.close();
  },

  start() {
    this.link = linkClient.of(oih.context);
    this.client = net.create(this.link);
    this.items = [];
    this.stack = [];
    this.setData({
      style: oih.themeStyle(),
      t: {
        loading: t('loading'),
        up: t('up'),
        empty: t('empty'),
        copy: t('copy'),
        playOn: t('playOn'),
        search: t('search'),
        remember: t('remember'),
        remembered: t('remembered'),
      },
    });
    return locate
      .locate(oih.context, this.link, this.client, upnp.dms.MEDIA_SERVER)
      .then((located) => {
        this.located = located;
        return located.device.load();
      })
      .then((device) => {
        if (!device.service(upnp.dms.CONTENT_DIRECTORY)) throw new Error(t('notServer'));
        this.info = device.info();
        this.server = new upnp.MediaServer(device);
        return this.server.prepare();
      })
      .then(() => {
        const name = this.info.friendlyName || oih.endpoint.name;
        oih.ui.setTitle(name).catch(() => {});
        this.setData({ canSearch: this.server.cd.hasAction('Search') === true });
        const found = this.located.found;
        locate.findRecord(this.link, this.info.udn, found.host, found.port).then((record) => {
          if (!this.closed) this.setData({ canRemember: this.link.available, remembered: !!record });
        });
        return this.open({ id: upnp.dms.ROOT, title: t('root') });
      })
      .catch((error) => this.setData({ loading: false, error: t('unreachable', { message: error.message }) }));
  },

  /** Shows a container: `{ id, title }`, or `{ search, title }` for search results. */
  open(entry) {
    this.stack.push(entry);
    return this.load(entry, 0);
  },

  load(entry, start) {
    const request = entry.search
      ? this.server.search(upnp.dms.ROOT, upnp.dms.titleContains(entry.search), { start, count: PAGE })
      : this.server.browse(entry.id, { start, count: PAGE });
    return request.then((result) => {
      if (this.closed) return;
      this.items = start === 0 ? result.items : this.items.concat(result.items);
      const shown = this.items.length;
      const total = Math.max(result.total, shown);
      this.setData({
        loading: false,
        selected: -1,
        renderers: [],
        here: entry.title,
        deep: this.stack.length > 1,
        rows: this.items.map(rowOf),
        more: shown < total && result.returned > 0 ? t('more', { shown, total }) : '',
      });
    });
  },

  report(error) {
    oih.ui.toast(error.message, { error: true });
  },

  onRow(event) {
    const index = Number(event.currentTarget.dataset.index);
    const item = this.items[index];
    if (!item) return;
    if (item.kind === 'container') {
      this.open({ id: item.id, title: item.title || item.id }).catch((error) => this.report(error));
    } else {
      this.setData({ selected: this.data.selected === index ? -1 : index, renderers: [] });
    }
  },

  onUp() {
    if (this.stack.length <= 1) return;
    this.stack.pop();
    this.load(this.stack[this.stack.length - 1], 0).catch((error) => this.report(error));
  },

  onMore() {
    this.load(this.stack[this.stack.length - 1], this.items.length).catch((error) => this.report(error));
  },

  onQuery(event) {
    this.setData({ query: event.detail.value });
  },

  onSearch() {
    const text = this.data.query.trim();
    if (!text) return;
    this.stack = this.stack.slice(0, 1);
    this.open({ search: text, title: '“' + text + '”' }).catch((error) => this.report(error));
  },

  onCopy() {
    const item = this.items[this.data.selected];
    if (item && item.uri) oih.ui.copy(item.uri).then(() => oih.ui.toast(t('copied')));
  },

  onFindRenderers() {
    if (!this.link.available || !this.link.has('datagram')) {
      oih.ui.toast(t('noSearch'), { error: true });
      return;
    }
    this.setData({ searching: true, renderers: [] });
    oih.ui.toast(t('searching'));
    upnp.ssdp
      .search(this.link, { st: upnp.dmr.MEDIA_RENDERER, timeout: 3000 })
      .then((answers) => {
        const seen = {};
        const renderers = [];
        answers.forEach((answer) => {
          const parsed = upnp.url.parse(answer.location);
          if (!parsed || seen[answer.address + parsed.port]) return;
          seen[answer.address + parsed.port] = true;
          const location = upnp.url.format({ scheme: 'http', host: answer.address, port: parsed.port, path: parsed.path });
          renderers.push({ location, name: answer.address });
        });
        this.found = renderers;
        this.setData({ searching: false, renderers });
        if (!renderers.length) oih.ui.toast(t('noRenderers'));
        renderers.forEach((renderer, index) => {
          new upnp.Device({ client: this.client, location: renderer.location })
            .load()
            .then((device) => {
              const name = device.info().friendlyName;
              if (name && !this.closed) this.setData({ [`renderers[${index}].name`]: name });
            })
            .catch(() => {});
        });
      })
      .catch((error) => {
        this.setData({ searching: false });
        oih.ui.toast(error.code === 'unsupported' ? t('noSearch') : error.message, { error: true });
      });
  },

  onPlayOn(event) {
    const renderer = this.data.renderers[Number(event.currentTarget.dataset.index)];
    const item = this.items[this.data.selected];
    if (!renderer || !item) return;
    const resource = item.resources[0] || {};
    new upnp.Device({ client: this.client, location: renderer.location })
      .load()
      .then((device) => {
        const player = new upnp.Renderer(device);
        return player.prepare().then(() =>
          player.playMedia(item.uri, {
            title: item.title,
            mimeType: resource.mimeType,
            upnpClass: item.upnpClass,
            artist: item.artist,
            album: item.album,
            albumArtUri: item.albumArtUri,
          }),
        );
      })
      .then(() => oih.ui.toast(t('playing', { name: renderer.name })))
      .catch((error) => this.report(error));
  },

  onRemember() {
    const name = this.info.friendlyName || oih.endpoint.name;
    locate
      .addRecord(this.link, name, this.located.found, this.info, this.located.location)
      .then(() => {
        this.setData({ remembered: true });
        return oih.ui.toast(t('added'));
      })
      .catch((error) => this.report(error));
  },
});
