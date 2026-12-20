const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const net = require('../../utils/libs/net/index.js');
const bytes = require('../../utils/libs/bytes/bytes.js');
const records = require('../../utils/libs/records/records.js');
const streamUtil = require('../../utils/stream.js');
const discover = require('../../utils/discover.js');
const netfs = require('../../utils/netfs_client.js');

const CONN_KEY = 'connection';
const CRED_KEY = 'credentials';

const PROTO_VALUES = ['auto', 'smb', 'webdav', 'webdavs', 'ftp', 'ftps', 'sftp', 'nfs', 's3'];
const SORT_VALUES = ['name', 'size', 'mtime'];

const TEXTS = {
  tabBrowse: { en: 'Browse', zh: '浏览' },
  tabDiscover: { en: 'Discover', zh: '发现' },
  tabConnect: { en: 'Connect', zh: '连接' },
  loading: { en: 'Loading…', zh: '加载中…' },
  refresh: { en: 'Refresh', zh: '刷新' },
  saveDevice: { en: 'Save', zh: '保存设备' },
  saved: { en: 'Saved', zh: '已保存' },
  disconnect: { en: 'Disconnect', zh: '断开' },
  freeSpace: { en: 'Free', zh: '可用' },
  sharesTitle: { en: 'Shares / Exports / Buckets', zh: '共享 / 导出 / 存储桶' },
  notConnectedYet: {
    en: 'No network filesystem connected yet. Scan the network or connect manually.',
    zh: '尚未连接远程网络文件系统，请扫描发现或手动配置连接。',
  },
  goDiscover: { en: 'Discover File Servers', zh: '扫描网络文件服务器' },
  goManual: { en: 'Manual Connection', zh: '手动连接' },
  filterPlaceholder: { en: 'Filter files…', zh: '搜索过滤文件…' },
  sortName: { en: 'Sort: Name', zh: '按名称排序' },
  sortSize: { en: 'Sort: Size', zh: '按大小排序' },
  sortTime: { en: 'Sort: Modified', zh: '按修改时间' },
  upDir: { en: 'Up', zh: '上一级' },
  uploadPhoto: { en: 'Upload Photo', zh: '上传图片' },
  newFolder: { en: 'New Folder', zh: '新建文件夹' },
  newFile: { en: 'New File', zh: '新建文本' },
  emptyDir: { en: 'This folder is empty.', zh: '当前目录为空。' },
  editView: { en: 'View / Edit', zh: '查看/编辑' },
  preview: { en: 'Preview', zh: '预览' },
  rename: { en: 'Rename', zh: '重命名' },
  del: { en: 'Delete', zh: '删除' },
  discoverTitle: { en: 'Auto-Discover Network Filesystems', zh: '自动发现远程网络文件系统' },
  discoverHint: {
    en: 'Scans the local or gateway network via mDNS (SMB/WebDAV/FTP/SFTP/NFS), WS-Discovery, NetBIOS, and ONC-RPC.',
    zh: '通过 mDNS（SMB/WebDAV/FTP/SFTP/NFS）、WS-Discovery、NetBIOS 与 ONC-RPC 扫描局域网或远程网关网络。',
  },
  scanNetwork: { en: 'Scan Network', zh: '扫描网络' },
  scanning: { en: 'Scanning…', zh: '正在扫描…' },
  noDiscovered: {
    en: 'No file servers responded. Try manual connection in the Connect tab.',
    zh: '未发现网络文件服务器，请切换到「连接」页手动输入地址。',
  },
  connect: { en: 'Connect', zh: '连接' },
  manualConnect: { en: 'Manual Connection', zh: '手动连接' },
  protocol: { en: 'Protocol', zh: '协议' },
  host: { en: 'Host / IP', zh: '主机 / IP' },
  port: { en: 'Port', zh: '端口' },
  shareOrBucket: { en: 'Share / Export / Bucket', zh: '共享名 / 导出 / 桶' },
  sharePlaceholder: { en: 'Optional (auto-list)', zh: '可选（自动枚举）' },
  basePath: { en: 'Base path', zh: '基础路径' },
  username: { en: 'Username / Access Key', zh: '用户名 / Access Key' },
  usernamePlaceholder: { en: 'Optional for guest/anonymous', zh: '访客/匿名可留空' },
  password: { en: 'Password / Secret Key', zh: '密码 / Secret Key' },
  domainOrRegion: { en: 'Domain / Workgroup / S3 Region (optional)', zh: '域 / 工作组 / S3 区域（可选）' },
  domainPlaceholder: { en: 'WORKGROUP or us-east-1', zh: '如 WORKGROUP 或 us-east-1' },
  connectNow: { en: 'Connect', zh: '立即连接' },
  connecting: { en: 'Connecting…', zh: '连接中…' },
  close: { en: 'Close', zh: '关闭' },
  saveChanges: { en: 'Save', zh: '保存修改' },
  copyText: { en: 'Copy', zh: '复制文本' },
  saveAlbum: { en: 'Save Image', zh: '保存到相册' },
  fileContentPh: { en: 'File content…', zh: '输入文件内容…' },
  confirm: { en: 'Confirm', zh: '确定' },
  cancel: { en: 'Cancel', zh: '取消' },
  dlgMkdirTitle: { en: 'Create Folder', zh: '新建文件夹' },
  dlgMkdirPh: { en: 'Folder name', zh: '文件夹名称' },
  dlgNewFileTitle: { en: 'Create Text File', zh: '新建文本文件' },
  dlgNewFilePh: { en: 'File name (e.g. notes.txt)', zh: '文件名（如 notes.txt）' },
  dlgRenameTitle: { en: 'Rename', zh: '重命名' },
  dlgRenamePh: { en: 'New name', zh: '新名称' },
  confirmDeleteTitle: { en: 'Delete', zh: '确认删除' },
  confirmDeleteMsg: { en: 'Delete this item permanently?', zh: '确定要永久删除该项吗？' },
  toastDone: { en: 'Done', zh: '操作成功' },
  toastSaved: { en: 'Saved to My Devices', zh: '已保存到我的设备' },
  toastCopied: { en: 'Copied', zh: '已复制' },
  errNoHost: { en: 'Enter a host or IP address first.', zh: '请先输入主机名或 IP 地址。' },
  errEmptyName: { en: 'Enter a valid name.', zh: '请输入有效名称。' },
  errNoPicker: { en: 'Media picker is unavailable in this container.', zh: '当前容器不支持选择图片。' },
};

function localizeMap(locale) {
  const out = {};
  Object.keys(TEXTS).forEach((k) => {
    out[k] = oih.localize(TEXTS[k], locale);
  });
  return out;
}

function formatTime(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  if (isNaN(d.getTime())) return '';
  const p = (n) => (n < 10 ? '0' + n : '' + n);
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function badgeFor(entry) {
  if (entry.isDir) return { text: 'DIR', cls: 'badge-dir' };
  if (entry.kind === 'image') return { text: 'IMG', cls: 'badge-img' };
  if (entry.kind === 'text') return { text: 'TXT', cls: 'badge-txt' };
  if (entry.kind === 'pdf') return { text: 'PDF', cls: '' };
  if (entry.kind === 'audio') return { text: 'AUD', cls: '' };
  if (entry.kind === 'video') return { text: 'VID', cls: '' };
  if (entry.kind === 'archive') return { text: 'ZIP', cls: '' };
  if (entry.isSymlink) return { text: 'LNK', cls: '' };
  return { text: 'FILE', cls: '' };
}

function decorateEntries(entries) {
  return (entries || []).map((e) => {
    const b = badgeFor(e);
    const meta = [];
    if (!e.isDir && e.size >= 0) meta.push(streamUtil.formatBytes(e.size));
    const ts = formatTime(e.mtime);
    if (ts) meta.push(ts);
    return Object.assign({}, e, {
      badge: b.text,
      badgeClass: b.cls,
      metaText: meta.join(' · '),
    });
  });
}

function buildCrumbs(path) {
  const norm = streamUtil.normalizePath(path || '/');
  const crumbs = [{ label: '/', path: '/' }];
  if (norm === '/') return crumbs;
  const parts = norm.split('/').filter(Boolean);
  let acc = '';
  for (let i = 0; i < parts.length; i++) {
    acc += '/' + parts[i];
    crumbs.push({ label: parts[i], path: acc });
  }
  return crumbs;
}

Page({
  data: {
    style: '',
    t: localizeMap('en'),
    tab: 'discover',
    busy: false,
    scanning: false,
    scanDone: false,
    loadingList: false,
    error: '',
    protoLabels: netfs.PROTOCOL_LABELS,
    protocolLabels: PROTO_VALUES.map((k) => netfs.PROTOCOL_LABELS[k] || k),
    protocolIdx: 0,
    sortLabels: ['Sort: Name', 'Sort: Size', 'Sort: Modified'],
    sortIdx: 0,

    // Connection form
    serverTitle: 'File Server',
    host: '',
    port: '445',
    protocol: 'auto',
    share: '',
    basePath: '/',
    username: '',
    password: '',
    domain: '',
    savedRecordId: '',

    // Connected state
    connectedInfo: null,
    shares: [],
    capacityText: '',
    capacityFreeText: '',
    capacityPct: 0,
    currentPath: '/',
    crumbs: [{ label: '/', path: '/' }],
    allEntries: [],
    visibleEntries: [],
    filterText: '',

    // Discovery
    discovered: [],

    // Preview / Editor modal
    previewOpen: false,
    previewLoading: false,
    previewName: '',
    previewPath: '',
    previewIsText: false,
    previewText: '',
    previewImgSrc: '',

    // Dialog modal
    dialogMode: '',
    dialogTitle: '',
    dialogName: '',
    dialogNamePh: '',
    dialogBody: '',
    dialogTargetPath: '',
    dialogBusy: false,
  },

  onLoad() {
    this._link = null;
    this._net = null;
    this._session = null;
    this._setup = false;

    oih.ready((ctx) => {
      const t = localizeMap(ctx.locale || 'en');
      this._link = linkClient.of(ctx);
      this._net = net.create(this._link);
      this._setup = !ctx.endpoint || !ctx.endpoint.host;

      const sortLabels = [t.sortName, t.sortSize, t.sortTime];
      const inferred = ctx.endpoint ? netfs.inferFromEndpoint(ctx.endpoint) : null;
      const protoIdx = inferred && PROTO_VALUES.indexOf(inferred.protocol) >= 0 ? PROTO_VALUES.indexOf(inferred.protocol) : 0;

      this.setData({
        style: oih.themeStyle(ctx.theme),
        t,
        sortLabels,
        savedRecordId: (this._link && this._link.device) || '',
        serverTitle: (inferred && inferred.name) || 'File Server',
        host: (inferred && inferred.host) || '',
        port: String((inferred && inferred.port) || 445),
        protocol: (inferred && inferred.protocol) || 'auto',
        protocolIdx: protoIdx,
        share: (inferred && inferred.share) || '',
        basePath: (inferred && inferred.path) || '/',
        username: (inferred && inferred.username) || '',
        tab: inferred && inferred.host ? 'connect' : 'discover',
      });

      this._restoreConfig().then(() => {
        if (this.data.host) {
          this._connectAndBrowse();
        } else {
          this.onScanNetwork();
        }
      });
    });
  },

  onUnload() {
    if (this._session) {
      this._session.close();
      this._session = null;
    }
    if (this._net) {
      this._net.close();
      this._net = null;
    }
  },

  _configStore() {
    if (!this._link || !this._link.available) return null;
    return this.data.savedRecordId ? this._link.config.device(this.data.savedRecordId) : this._link.config;
  },

  _restoreConfig() {
    const store = this._configStore();
    if (!store) return Promise.resolve();
    return Promise.all([
      store.get(CONN_KEY).catch(() => null),
      store.get(CRED_KEY).catch(() => null),
    ]).then(([savedConn, savedCred]) => {
      const patch = {};
      if (savedConn && typeof savedConn === 'object') {
        if (!this.data.host && savedConn.host) patch.host = savedConn.host;
        if (savedConn.port && (!this.data.host || savedConn.host === this.data.host)) {
          patch.port = String(savedConn.port);
        }
        if (savedConn.protocol && PROTO_VALUES.indexOf(savedConn.protocol) >= 0) {
          patch.protocol = savedConn.protocol;
          patch.protocolIdx = PROTO_VALUES.indexOf(savedConn.protocol);
        }
        if (savedConn.share && !this.data.share) patch.share = savedConn.share;
        if (savedConn.basePath && this.data.basePath === '/') patch.basePath = savedConn.basePath;
        if (savedConn.domain) patch.domain = savedConn.domain;
      }
      if (savedCred && typeof savedCred === 'object') {
        if (savedCred.username && !this.data.username) patch.username = savedCred.username;
        if (savedCred.password) patch.password = savedCred.password;
      }
      if (Object.keys(patch).length > 0) this.setData(patch);
    });
  },

  _persistConfig() {
    const store = this._configStore();
    if (!store) return;
    store
      .set(CONN_KEY, {
        host: this.data.host,
        port: Number(this.data.port) || 445,
        protocol: this.data.protocol,
        share: this.data.share,
        basePath: this.data.basePath,
        domain: this.data.domain,
      })
      .catch(() => {});
    if (this.data.username || this.data.password) {
      store
        .set(CRED_KEY, {
          username: this.data.username,
          password: this.data.password,
        })
        .catch(() => {});
    }
  },

  onSelectTab(e) {
    this.setData({ tab: e.currentTarget.dataset.tab, error: '' });
  },

  onInput(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ [field]: e.detail.value });
  },

  onFilterInput(e) {
    const text = e.detail.value || '';
    this.setData({ filterText: text });
    this._applyFilterAndSort();
  },

  onSortChange(e) {
    this.setData({ sortIdx: Number(e.detail.value) || 0 });
    this._applyFilterAndSort();
  },

  onProtocolChange(e) {
    const idx = Number(e.detail.value) || 0;
    const proto = PROTO_VALUES[idx] || 'auto';
    const patch = { protocolIdx: idx, protocol: proto };
    if (proto !== 'auto') {
      patch.port = String(netfs.defaultPortFor(proto));
    }
    this.setData(patch);
  },

  _applyFilterAndSort() {
    const q = String(this.data.filterText || '').trim().toLowerCase();
    const sortBy = SORT_VALUES[this.data.sortIdx] || 'name';
    const filtered = q
      ? this.data.allEntries.filter((e) => e.name.toLowerCase().indexOf(q) >= 0)
      : this.data.allEntries;
    const sorted = streamUtil.sortEntries(filtered, sortBy);
    this.setData({ visibleEntries: decorateEntries(sorted) });
  },

  _updateCapacity(cap) {
    if (!cap || !cap.total) {
      this.setData({ capacityText: '', capacityFreeText: '', capacityPct: 0 });
      return;
    }
    const pct = Math.max(0, Math.min(100, Math.round((cap.used / cap.total) * 100)));
    this.setData({
      capacityText: `${streamUtil.formatBytes(cap.used)} / ${streamUtil.formatBytes(cap.total)} (${pct}%)`,
      capacityFreeText: streamUtil.formatBytes(cap.free),
      capacityPct: pct,
    });
  },

  _connectAndBrowse() {
    const host = String(this.data.host || '').trim();
    if (!host) {
      this.setData({ error: this.data.t.errNoHost });
      return;
    }
    if (this._session) {
      this._session.close();
      this._session = null;
    }
    this.setData({ busy: true, error: '' });
    const session = new netfs.NetFsSession(this._net, {
      host,
      port: Number(this.data.port) || 0,
      protocol: this.data.protocol,
      share: this.data.share,
      path: this.data.basePath || '/',
      username: this.data.username,
      password: this.data.password,
      domain: this.data.domain,
    });
    this._session = session;

    session
      .connect()
      .then((info) => {
        const startPath = info.protocol === 'sftp' ? info.homePath || '/' : '/';
        const protoIdx = PROTO_VALUES.indexOf(info.protocol);
        this.setData({
          busy: false,
          connectedInfo: info,
          shares: info.shares || [],
          protocol: info.protocol,
          protocolIdx: protoIdx >= 0 ? protoIdx : 0,
          port: String(info.port),
          share: info.share || this.data.share,
          serverTitle: this.data.serverTitle && this.data.serverTitle !== 'File Server' ? this.data.serverTitle : host,
          tab: 'browse',
          currentPath: startPath,
          crumbs: buildCrumbs(startPath),
        });
        this._updateCapacity(info.capacity);
        this._persistConfig();
        return this._loadDir(startPath);
      })
      .catch((err) => {
        if (this._session === session) {
          session.close();
          this._session = null;
        }
        this.setData({
          busy: false,
          connectedInfo: null,
          error: (err && err.message) || String(err),
          tab: 'connect',
        });
      });
  },

  _loadDir(path) {
    if (!this._session) return Promise.resolve();
    const target = streamUtil.normalizePath(path || '/');
    this.setData({ loadingList: true, error: '', currentPath: target, crumbs: buildCrumbs(target) });
    return this._session
      .listDir(target, SORT_VALUES[this.data.sortIdx] || 'name')
      .then((entries) => {
        this.setData({ loadingList: false, allEntries: entries });
        this._applyFilterAndSort();
      })
      .catch((err) => {
        this.setData({ loadingList: false, error: (err && err.message) || String(err) });
      });
  },

  onManualConnect() {
    this._connectAndBrowse();
  },

  onDisconnect() {
    if (this._session) {
      this._session.close();
      this._session = null;
    }
    this.setData({
      connectedInfo: null,
      shares: [],
      allEntries: [],
      visibleEntries: [],
      capacityText: '',
      tab: 'connect',
      error: '',
    });
  },

  onRefresh() {
    if (!this._session) return;
    this._loadDir(this.data.currentPath);
    this._session.statFs(this.data.currentPath).then((cap) => {
      if (cap) this._updateCapacity(cap);
    });
  },

  onSelectShare(e) {
    const name = e.currentTarget.dataset.share;
    if (!this._session || !name) return;
    this.setData({ busy: true, error: '' });
    this._session
      .selectShare(name)
      .then((info) => {
        this.setData({
          busy: false,
          connectedInfo: info,
          share: name,
          currentPath: '/',
          crumbs: buildCrumbs('/'),
        });
        this._updateCapacity(info.capacity);
        this._persistConfig();
        return this._loadDir('/');
      })
      .catch((err) => {
        this.setData({ busy: false, error: (err && err.message) || String(err) });
      });
  },

  onJumpPath(e) {
    this._loadDir(e.currentTarget.dataset.path || '/');
  },

  onGoUp() {
    const parent = streamUtil.dirname(this.data.currentPath);
    this._loadDir(parent);
  },

  onTapEntry(e) {
    const ds = e.currentTarget.dataset;
    if (ds.dir) {
      if (this.data.connectedInfo && this.data.connectedInfo.protocol === 'smb' && !this.data.connectedInfo.share) {
        this.onSelectShare({ currentTarget: { dataset: { share: ds.name } } });
        return;
      }
      this._loadDir(ds.path);
      return;
    }
    if (ds.kind === 'text' || ds.kind === 'image') {
      this.onPreviewEntry(e);
    }
  },

  onPreviewEntry(e) {
    if (!this._session) return;
    const ds = e.currentTarget.dataset;
    const isText = ds.kind === 'text';
    this.setData({
      previewOpen: true,
      previewLoading: true,
      previewName: ds.name,
      previewPath: ds.path,
      previewIsText: isText,
      previewText: '',
      previewImgSrc: '',
      error: '',
    });

    this._session
      .readFile(ds.path, { maxBytes: isText ? 512 * 1024 : 8 * 1024 * 1024 })
      .then((data) => {
        if (isText) {
          this.setData({
            previewLoading: false,
            previewText: bytes.decodeText(data),
          });
        } else {
          const mime = streamUtil.mimeOf(ds.name);
          const b64 = bytes.toBase64(data);
          this.setData({
            previewLoading: false,
            previewImgSrc: `data:${mime};base64,${b64}`,
          });
        }
      })
      .catch((err) => {
        this.setData({
          previewOpen: false,
          previewLoading: false,
          error: (err && err.message) || String(err),
        });
      });
  },

  onClosePreview() {
    this.setData({ previewOpen: false, previewImgSrc: '', previewText: '' });
  },

  onSavePreviewText() {
    if (!this._session || !this.data.previewPath) return;
    this.setData({ busy: true, error: '' });
    this._session
      .writeText(this.data.previewPath, this.data.previewText)
      .then(() => {
        this.setData({ busy: false, previewOpen: false });
        wx.showToast({ title: this.data.t.toastDone, icon: 'success' });
        this._loadDir(this.data.currentPath);
      })
      .catch((err) => {
        this.setData({ busy: false, error: (err && err.message) || String(err) });
      });
  },

  onCopyPreviewText() {
    wx.setClipboardData({
      data: this.data.previewText || '',
      success: () => wx.showToast({ title: this.data.t.toastCopied, icon: 'success' }),
    });
  },

  onSavePreviewImage() {
    if (!this.data.previewImgSrc || !wx.getFileSystemManager) return;
    const b64 = this.data.previewImgSrc.split(',')[1] || '';
    const tmpPath = `${wx.env && wx.env.USER_DATA_PATH ? wx.env.USER_DATA_PATH : '/tmp'}/netfs_preview_${Date.now()}.png`;
    try {
      wx.getFileSystemManager().writeFile({
        filePath: tmpPath,
        data: b64,
        encoding: 'base64',
        success: () => {
          wx.saveImageToPhotosAlbum({
            filePath: tmpPath,
            success: () => wx.showToast({ title: this.data.t.toastDone, icon: 'success' }),
          });
        },
      });
    } catch (_) {}
  },

  onUploadPhoto() {
    if (!this._session) return;
    const chooser = wx.chooseMedia || wx.chooseImage;
    if (!chooser || !wx.getFileSystemManager) {
      this.setData({ error: this.data.t.errNoPicker });
      return;
    }
    const handleFile = (tempFilePath) => {
      const fname = `upload_${Date.now()}.jpg`;
      const dest = streamUtil.joinPath(this.data.currentPath, fname);
      this.setData({ busy: true, error: '' });
      wx.getFileSystemManager().readFile({
        filePath: tempFilePath,
        success: (res) => {
          const buf = res.data instanceof ArrayBuffer ? new Uint8Array(res.data) : bytes.fromBase64(res.data);
          this._session
            .writeFile(dest, buf, 'image/jpeg')
            .then(() => {
              this.setData({ busy: false });
              wx.showToast({ title: this.data.t.toastDone, icon: 'success' });
              this._loadDir(this.data.currentPath);
            })
            .catch((err) => {
              this.setData({ busy: false, error: (err && err.message) || String(err) });
            });
        },
        fail: (err) => {
          this.setData({ busy: false, error: (err && err.errMsg) || 'Read file failed' });
        },
      });
    };
    if (wx.chooseMedia) {
      wx.chooseMedia({
        count: 1,
        mediaType: ['image'],
        success: (r) => {
          if (r.tempFiles && r.tempFiles[0]) handleFile(r.tempFiles[0].tempFilePath);
        },
      });
    } else {
      wx.chooseImage({
        count: 1,
        success: (r) => {
          if (r.tempFilePaths && r.tempFilePaths[0]) handleFile(r.tempFilePaths[0]);
        },
      });
    }
  },

  onOpenMkdir() {
    this.setData({
      dialogMode: 'mkdir',
      dialogTitle: this.data.t.dlgMkdirTitle,
      dialogName: '',
      dialogNamePh: this.data.t.dlgMkdirPh,
      dialogBody: '',
      dialogTargetPath: '',
    });
  },

  onOpenNewFile() {
    this.setData({
      dialogMode: 'newfile',
      dialogTitle: this.data.t.dlgNewFileTitle,
      dialogName: '',
      dialogNamePh: this.data.t.dlgNewFilePh,
      dialogBody: '',
      dialogTargetPath: '',
    });
  },

  onOpenRename(e) {
    const ds = e.currentTarget.dataset;
    this.setData({
      dialogMode: 'rename',
      dialogTitle: this.data.t.dlgRenameTitle,
      dialogName: ds.name || '',
      dialogNamePh: this.data.t.dlgRenamePh,
      dialogBody: '',
      dialogTargetPath: ds.path || '',
    });
  },

  onDialogCancel() {
    this.setData({ dialogMode: '', dialogBusy: false });
  },

  onDialogConfirm() {
    if (!this._session) return;
    const name = String(this.data.dialogName || '').trim();
    if (!name || name.indexOf('/') >= 0 || name.indexOf('\\') >= 0) {
      this.setData({ error: this.data.t.errEmptyName });
      return;
    }
    this.setData({ dialogBusy: true, error: '' });
    let op;
    if (this.data.dialogMode === 'mkdir') {
      op = this._session.mkdir(streamUtil.joinPath(this.data.currentPath, name));
    } else if (this.data.dialogMode === 'newfile') {
      op = this._session.writeText(streamUtil.joinPath(this.data.currentPath, name), this.data.dialogBody || '');
    } else if (this.data.dialogMode === 'rename') {
      const parent = streamUtil.dirname(this.data.dialogTargetPath);
      op = this._session.rename(this.data.dialogTargetPath, streamUtil.joinPath(parent, name));
    } else {
      this.setData({ dialogBusy: false, dialogMode: '' });
      return;
    }

    op.then(() => {
      this.setData({ dialogBusy: false, dialogMode: '' });
      wx.showToast({ title: this.data.t.toastDone, icon: 'success' });
      this._loadDir(this.data.currentPath);
    }).catch((err) => {
      this.setData({ dialogBusy: false, error: (err && err.message) || String(err) });
    });
  },

  onDeleteEntry(e) {
    if (!this._session) return;
    const ds = e.currentTarget.dataset;
    wx.showModal({
      title: this.data.t.confirmDeleteTitle,
      content: `${this.data.t.confirmDeleteMsg}\n${ds.name}`,
      success: (res) => {
        if (!res.confirm) return;
        this.setData({ busy: true, error: '' });
        this._session
          .remove(ds.path, !!ds.dir)
          .then(() => {
            this.setData({ busy: false });
            wx.showToast({ title: this.data.t.toastDone, icon: 'success' });
            this._loadDir(this.data.currentPath);
          })
          .catch((err) => {
            this.setData({ busy: false, error: (err && err.message) || String(err) });
          });
      },
    });
  },

  onScanNetwork() {
    if (!this._link) return;
    this.setData({ scanning: true, error: '' });
    discover
      .discoverAll(this._link, { timeout: 2500 })
      .then((list) => {
        const decorated = list.map((item) =>
          Object.assign({}, item, {
            sharesText: item.shares && item.shares.length ? item.shares.join(', ') : '',
          })
        );
        this.setData({ scanning: false, scanDone: true, discovered: decorated });
      })
      .catch((err) => {
        this.setData({ scanning: false, scanDone: true, error: (err && err.message) || String(err) });
      });
  },

  onPickDiscovered(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const item = this.data.discovered[idx];
    if (!item) return;
    this._selectDiscovered(item, item.primaryProtocol);
  },

  onPickDiscoveredProtocol(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const proto = e.currentTarget.dataset.protocol;
    const item = this.data.discovered[idx];
    if (!item || !proto) return;
    this._selectDiscovered(item, proto);
  },

  _selectDiscovered(item, proto) {
    const ep = (item.endpoints && item.endpoints[proto]) || {};
    const port = ep.port || netfs.defaultPortFor(proto);
    const protoIdx = PROTO_VALUES.indexOf(proto);
    this.setData({
      serverTitle: item.name || item.host,
      host: item.host,
      port: String(port),
      protocol: proto,
      protocolIdx: protoIdx >= 0 ? protoIdx : 0,
      share: (item.shares && item.shares[0]) || '',
      basePath: ep.path || '/',
      username: ep.username || this.data.username,
      domain: item.workgroup || this.data.domain,
      tab: 'connect',
    });
    this._connectAndBrowse();
  },

  onSaveDevice() {
    if (!this._link || !this._link.available || !this.data.host) return;
    const hints = {
      host: this.data.host,
      port: Number(this.data.port) || 445,
      protocol: this.data.protocol,
      share: this.data.share,
      path: this.data.basePath,
    };
    const name = String(this.data.serverTitle || this.data.host).slice(0, 64);
    records
      .save(this._link, {
        id: this.data.savedRecordId || undefined,
        name,
        hints,
      })
      .then((rec) => {
        if (rec && rec.id) {
          this.setData({ savedRecordId: rec.id });
          this._persistConfig();
          wx.showToast({ title: this.data.t.toastSaved, icon: 'success' });
        }
      })
      .catch((err) => {
        this.setData({ error: (err && err.message) || String(err) });
      });
  },
});
