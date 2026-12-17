const oih = require('../../utils/oih.js');
const nas = require('../../utils/nas.js');
const text = require('../../utils/text.js');

const MAX_INLINE_PREVIEW = 512 * 1024;

function buildTexts() {
  const out = {};
  const keys = Object.keys(text.texts);
  for (let i = 0; i < keys.length; i += 1) {
    out[keys[i]] = oih.localize(text.texts[keys[i]]);
  }
  return out;
}

function errorMessage(error, t) {
  const msg = error && error.message ? String(error.message) : '';
  if (!msg || msg === 'unreachable') return t.unreachable;
  return msg;
}

function badgeForKind(kind, t) {
  if (kind === 'dir') return t.kindDir;
  if (kind === 'image') return t.kindImage;
  if (kind === 'text') return t.kindText;
  if (kind === 'audio') return t.kindAudio;
  if (kind === 'video') return t.kindVideo;
  if (kind === 'archive') return t.kindArchive;
  return t.kindFile;
}

Page({
  data: {
    style: '',
    t: {},
    error: '',
    storageTitle: 'Mini NAS',
    backendText: '',
    mountBadge: '',
    mounted: false,
    readOnly: false,
    totalBytes: 0,
    usedText: '',
    totalText: '',
    freeText: '',
    usagePct: 0,
    storageError: '',

    currentPath: '/',
    crumbs: [{ label: '/', path: '/' }],
    loadingList: false,
    uploading: false,
    entries: [],

    // Preview modal
    previewOpen: false,
    previewLoading: false,
    previewName: '',
    previewPath: '',
    previewImgSrc: '',
    previewHasText: false,
    previewText: '',

    // Dialog modal (mkdir | rename | note)
    dialogMode: '',
    dialogTitle: '',
    dialogName: '',
    dialogNamePh: '',
    dialogBody: '',
    dialogBusy: false,
  },

  onLoad(query) {
    this._ready = false;
    this._stopped = false;
    this._previewBytes = null;
    this._renameFrom = '';

    oih
      .ready(query)
      .then(() => {
        if (this._stopped) return;
        this._ready = true;
        const t = buildTexts();
        this._t = t;
        const title = (oih.endpoint && oih.endpoint.name) || t.title;
        oih.ui.setTitle(title).catch(() => {});
        this.setData({
          style: oih.themeStyle(),
          t,
          storageTitle: title,
          mountBadge: t.loading,
        });
        return this.refreshAll();
      })
      .catch((error) => {
        const t = buildTexts();
        this._t = t;
        this.setData({ t, error: errorMessage(error, t) });
      });
  },

  onUnload() {
    this._stopped = true;
  },

  onPullDownRefresh() {
    const work = this._ready ? this.refreshAll() : Promise.resolve();
    work.then(
      () => wx.stopPullDownRefresh(),
      () => wx.stopPullDownRefresh(),
    );
  },

  onRefresh() {
    if (this._ready) this.refreshAll();
  },

  refreshAll() {
    return this.refreshInfo().then((mounted) => {
      if (mounted && !this._stopped) {
        return this.loadDir(this.data.currentPath);
      }
    });
  },

  refreshInfo() {
    return oih.device
      .json('/api/info', { timeout: 8000 })
      .then((info) => {
        if (this._stopped || !info || typeof info !== 'object') return false;
        const t = this._t;
        const bObj = nas.BACKEND_LABELS[info.backend];
        const backendLabel = bObj ? oih.localize(bObj) : (info.backend || '');
        const mounted = Boolean(info.mounted);
        let mountBadge = t.notMounted;
        if (mounted) mountBadge = t.mounted;
        else if (info.waiting_usb) mountBadge = t.waitingUsb;

        const total = Number(info.total_bytes) || 0;
        const used = Number(info.used_bytes) || 0;
        const free = Number(info.free_bytes) || 0;
        const sub = [backendLabel, info.label].filter(Boolean).join(' · ');

        this.setData({
          error: '',
          storageTitle: info.name || this.data.storageTitle,
          backendText: sub,
          mountBadge,
          mounted,
          readOnly: Boolean(info.read_only),
          totalBytes: total,
          usedText: nas.formatBytes(used),
          totalText: nas.formatBytes(total),
          freeText: nas.formatBytes(free),
          usagePct: nas.usagePercent(used, total),
          storageError: info.error || '',
        });
        return mounted;
      })
      .catch((error) => {
        if (this._stopped) return false;
        this.setData({ error: errorMessage(error, this._t), mounted: false });
        return false;
      });
  },

  onRemount() {
    oih.device
      .json('/api/remount', { method: 'POST', data: '{}', header: { 'content-type': 'application/json' }, timeout: 15000 })
      .then(() => this.refreshAll())
      .catch((error) => {
        if (!this._stopped) oih.ui.toast(errorMessage(error, this._t), { error: true });
      });
  },

  loadDir(path) {
    const target = path || '/';
    this.setData({
      loadingList: true,
      currentPath: target,
      crumbs: nas.breadcrumbs(target),
    });
    return oih.device
      .json('/api/list?path=' + encodeURIComponent(target), { timeout: 10000 })
      .then((res) => {
        if (this._stopped) return;
        const raw = res && Array.isArray(res.entries) ? res.entries : [];
        const t = this._t;
        const entries = raw.map((e) => {
          const kind = nas.fileKind(e);
          const parts = [];
          if (!e.dir) parts.push(nas.formatBytes(e.size));
          const dt = nas.formatDate(e.mtime);
          if (dt) parts.push(dt);
          return {
            name: e.name || '',
            path: e.path || nas.joinPath(target, e.name),
            dir: Boolean(e.dir),
            size: Number(e.size) || 0,
            kind,
            badge: badgeForKind(kind, t),
            metaText: parts.join(' · '),
          };
        });
        const actual = (res && res.path) || target;
        this.setData({
          loadingList: false,
          error: '',
          currentPath: actual,
          crumbs: nas.breadcrumbs(actual),
          entries,
        });
      })
      .catch((error) => {
        if (this._stopped) return;
        this.setData({ loadingList: false, error: errorMessage(error, this._t) });
      });
  },

  onJumpPath(event) {
    const path = event.currentTarget.dataset.path || '/';
    this.loadDir(path);
  },

  onGoUp() {
    this.loadDir(nas.parentPath(this.data.currentPath));
  },

  onTapEntry(event) {
    const ds = event.currentTarget.dataset;
    if (ds.dir) {
      this.loadDir(ds.path);
      return;
    }
    if (ds.kind === 'image' || ds.kind === 'text') {
      this._openPreview(ds.path, ds.name, ds.kind, Number(ds.size) || 0);
    } else {
      this._copyFileUrl(ds.path);
    }
  },

  onPreviewBtn(event) {
    const ds = event.currentTarget.dataset;
    this._openPreview(ds.path, ds.name, ds.kind, Number(ds.size) || 0);
  },

  _copyFileUrl(path) {
    const url = oih.device.url('/api/file?path=' + encodeURIComponent(path) + '&download=1');
    oih.ui.copy(url).then(() => oih.ui.toast(this._t.copied)).catch(() => {});
  },

  onCopyLink(event) {
    const path = event.currentTarget.dataset.path;
    if (path) this._copyFileUrl(path);
  },

  // ---------------- Preview ----------------

  _openPreview(path, name, kind, size) {
    if (size > MAX_INLINE_PREVIEW) {
      oih.ui.toast(this._t.tooLargePreview, { error: true });
      return;
    }
    this._previewBytes = null;
    this.setData({
      previewOpen: true,
      previewLoading: true,
      previewName: name || path,
      previewPath: path,
      previewImgSrc: '',
      previewHasText: false,
      previewText: '',
    });

    const url = '/api/file?path=' + encodeURIComponent(path);
    if (kind === 'image') {
      oih.device
        .request(url, { method: 'GET', responseType: 'arraybuffer', timeout: 20000 })
        .then((res) => {
          if (this._stopped || !this.data.previewOpen) return;
          const bytes = nas.toUint8Array(res.data);
          this._previewBytes = bytes;
          const src = nas.imageDataUrl(bytes, name);
          this.setData({ previewLoading: false, previewImgSrc: src });
        })
        .catch((error) => {
          if (this._stopped) return;
          this.setData({ previewLoading: false });
          oih.ui.toast(errorMessage(error, this._t), { error: true });
        });
    } else {
      oih.device
        .request(url, { method: 'GET', dataType: 'text', timeout: 15000 })
        .then((res) => {
          if (this._stopped || !this.data.previewOpen) return;
          this.setData({
            previewLoading: false,
            previewHasText: true,
            previewText: typeof res.data === 'string' ? res.data : JSON.stringify(res.data || '', null, 2),
          });
        })
        .catch((error) => {
          if (this._stopped) return;
          this.setData({ previewLoading: false });
          oih.ui.toast(errorMessage(error, this._t), { error: true });
        });
    }
  },

  onClosePreview() {
    this._previewBytes = null;
    this.setData({
      previewOpen: false,
      previewImgSrc: '',
      previewHasText: false,
      previewText: '',
    });
  },

  onCopyPreviewText() {
    oih.ui.copy(this.data.previewText).then(() => oih.ui.toast(this._t.copied)).catch(() => {});
  },

  onSavePreviewImage() {
    const bytes = this._previewBytes;
    const fsMgr = typeof wx.getFileSystemManager === 'function' ? wx.getFileSystemManager() : null;
    const saveAlbum = wx.saveImageToPhotosAlbum;
    const userDir = wx.env && wx.env.USER_DATA_PATH;
    if (!bytes || !fsMgr || typeof fsMgr.writeFile !== 'function' || typeof saveAlbum !== 'function' || !userDir) {
      oih.ui.toast(this._t.uploadUnsupported, { error: true });
      return;
    }
    const ext = nas.extOf(this.data.previewName) || 'jpg';
    const filePath = `${userDir}/nas_${Date.now()}.${ext}`;
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    fsMgr.writeFile({
      filePath,
      data: buf,
      success: () => {
        saveAlbum({
          filePath,
          success: () => oih.ui.toast(this._t.savedAlbum),
          fail: (err) => oih.ui.toast((err && err.errMsg) || this._t.uploadUnsupported, { error: true }),
        });
      },
      fail: (err) => oih.ui.toast((err && err.errMsg) || this._t.uploadUnsupported, { error: true }),
    });
  },

  // ---------------- Upload / Create / Rename / Delete ----------------

  onUpload() {
    if (this.data.uploading || this.data.readOnly) return;
    const choose = wx.chooseMessageFile;
    const fsMgr = typeof wx.getFileSystemManager === 'function' ? wx.getFileSystemManager() : null;
    if (typeof choose !== 'function' || !fsMgr || typeof fsMgr.readFile !== 'function') {
      oih.ui.toast(this._t.uploadUnsupported, { error: true });
      return;
    }
    choose({
      count: 1,
      type: 'all',
      success: (picked) => {
        const file = picked && picked.tempFiles && picked.tempFiles[0];
        if (!file || !file.path) return;
        const rawName = file.name || file.path.split('/').pop() || ('file_' + Date.now());
        const name = rawName.replace(/[\\/]/g, '_');
        fsMgr.readFile({
          filePath: file.path,
          success: (readRes) => {
            this._uploadBytes(nas.joinPath(this.data.currentPath, name), readRes.data);
          },
          fail: (err) => oih.ui.toast((err && err.errMsg) || this._t.unreachable, { error: true }),
        });
      },
    });
  },

  _uploadBytes(destPath, data) {
    this.setData({ uploading: true });
    oih.device
      .request('/api/upload?path=' + encodeURIComponent(destPath), {
        method: 'POST',
        data,
        header: { 'content-type': 'application/octet-stream' },
        timeout: 180000,
      })
      .then((res) => {
        if (this._stopped) return;
        this.setData({ uploading: false });
        if ((res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300) {
          oih.ui.toast(this._t.uploaded);
          this.refreshAll();
        } else {
          const msg = (res.data && res.data.error) || this._t.unreachable;
          oih.ui.toast(String(msg), { error: true });
        }
      })
      .catch((error) => {
        if (this._stopped) return;
        this.setData({ uploading: false });
        oih.ui.toast(errorMessage(error, this._t), { error: true });
      });
  },

  onOpenMkdir() {
    this.setData({
      dialogMode: 'mkdir',
      dialogTitle: this._t.newFolder,
      dialogName: '',
      dialogNamePh: this._t.folderNamePh,
      dialogBody: '',
      dialogBusy: false,
    });
  },

  onOpenNewNote() {
    this.setData({
      dialogMode: 'note',
      dialogTitle: this._t.newNote,
      dialogName: 'note.txt',
      dialogNamePh: this._t.fileNamePh,
      dialogBody: '',
      dialogBusy: false,
    });
  },

  onOpenRename(event) {
    const ds = event.currentTarget.dataset;
    this._renameFrom = ds.path || '';
    this.setData({
      dialogMode: 'rename',
      dialogTitle: this._t.rename,
      dialogName: ds.name || '',
      dialogNamePh: this._t.newNamePh,
      dialogBody: '',
      dialogBusy: false,
    });
  },

  onDialogNameInput(event) {
    this.setData({ dialogName: event.detail.value });
  },

  onDialogBodyInput(event) {
    this.setData({ dialogBody: event.detail.value });
  },

  onDialogCancel() {
    this.setData({ dialogMode: '', dialogBusy: false });
  },

  onDialogConfirm() {
    const name = String(this.data.dialogName || '').trim();
    if (!nas.isValidSegment(name)) {
      oih.ui.toast(this._t.invalidName, { error: true });
      return;
    }
    const mode = this.data.dialogMode;
    this.setData({ dialogBusy: true });

    let req;
    if (mode === 'mkdir') {
      req = oih.device.json('/api/mkdir', {
        method: 'POST',
        header: { 'content-type': 'application/json' },
        data: { path: nas.joinPath(this.data.currentPath, name) },
      });
    } else if (mode === 'rename') {
      const toPath = nas.joinPath(nas.parentPath(this._renameFrom), name);
      req = oih.device.json('/api/rename', {
        method: 'POST',
        header: { 'content-type': 'application/json' },
        data: { from: this._renameFrom, to: toPath },
      });
    } else if (mode === 'note') {
      const dest = nas.joinPath(this.data.currentPath, name);
      req = oih.device.request('/api/upload?path=' + encodeURIComponent(dest), {
        method: 'POST',
        header: { 'content-type': 'text/plain; charset=utf-8' },
        data: this.data.dialogBody || '',
      }).then((res) => {
        if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
          throw new Error((res.data && res.data.error) || 'upload failed');
        }
      });
    } else {
      this.setData({ dialogMode: '', dialogBusy: false });
      return;
    }

    req
      .then(() => {
        if (this._stopped) return;
        this.setData({ dialogMode: '', dialogBusy: false });
        this.refreshAll();
      })
      .catch((error) => {
        if (this._stopped) return;
        this.setData({ dialogBusy: false });
        oih.ui.toast(errorMessage(error, this._t), { error: true });
      });
  },

  onDeleteEntry(event) {
    const ds = event.currentTarget.dataset;
    if (!ds.path) return;
    wx.showModal({
      title: this._t.confirmDelTitle,
      content: `${this._t.confirmDel}\n${ds.name || ds.path}`,
      success: (choice) => {
        if (!choice.confirm) return;
        oih.device
          .json('/api/delete', {
            method: 'POST',
            header: { 'content-type': 'application/json' },
            data: { path: ds.path },
          })
          .then(() => this.refreshAll())
          .catch((error) => {
            if (!this._stopped) oih.ui.toast(errorMessage(error, this._t), { error: true });
          });
      },
    });
  },
});
