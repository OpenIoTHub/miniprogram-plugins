const oih = require('../../utils/oih.js');
const device = require('../../utils/device.js');
const api = require('../../utils/api.js');
const keys = require('../../utils/keys.js');

const TEXTS = {
  title: { en: 'Phicomm R1', zh: '斐讯 R1' },
  volume: { en: 'Volume:', zh: '音量：' },
  down: { en: 'Down', zh: '减小' },
  mute: { en: 'Mute', zh: '静音' },
  up: { en: 'Up', zh: '增大' },
  media: { en: 'Media:', zh: '媒体播放：' },
  previous: { en: 'Previous', zh: '上一首' },
  rewind: { en: 'Rewind', zh: '快退' },
  play: { en: 'Play', zh: '播放' },
  pause: { en: 'Pause', zh: '暂停' },
  stop: { en: 'Stop', zh: '停止' },
  fastForward: { en: 'Fast-forward', zh: '快进' },
  next: { en: 'Next', zh: '下一首' },
  close: { en: 'Close', zh: '关闭' },
  eject: { en: 'Eject', zh: '弹出' },
  record: { en: 'Record', zh: '录音' },
  screen: { en: 'View screenshot', zh: '查看屏幕截图' },
  key: { en: 'Key:', zh: '按键：' },
  power: { en: 'Power off / restart:', zh: '关机 / 重启：' },
  powerOff: { en: 'Power off', zh: '关机' },
  restart: { en: 'Restart', zh: '重启' },
  bluetooth: { en: 'Bluetooth status', zh: '蓝牙状态' },
  bluetoothOn: { en: 'Turn on Bluetooth', zh: '打开蓝牙' },
  bluetoothOff: { en: 'Turn off Bluetooth', zh: '关闭蓝牙' },
  apps: { en: 'Apps', zh: '应用' },
  install: { en: 'Install APK', zh: '安装 APK' },
  uninstallLabel: { en: 'App to uninstall:', zh: '选择要卸载的应用：' },
  refresh: { en: 'Refresh app list', zh: '刷新应用列表' },
  uninstallTitle: { en: 'Uninstall this package?', zh: '确认卸载应用包？' },
  remove: { en: 'Delete', zh: '删除' },
  adb: { en: 'ADB (kill/start/reconnect):', zh: 'ADB（kill/start/reconnect）：' },
  adbHint: { en: 'ADB arguments, e.g. kill-server', zh: 'adb 命令参数，例如 kill-server' },
  shellHint: { en: 'Shell command to run on device', zh: '在设备上执行的 shell 命令' },
  runAdb: { en: 'Run ADB command', zh: '执行上述 adb 命令' },
  runShell: { en: 'Run command', zh: '执行上述命令' },
  unsupported: { en: 'This action is not available here', zh: '这里不能做这个操作' },
  details: { en: 'Device details', zh: '设备详情' },
};

function ask(title) {
  const modal = typeof wx === 'undefined' ? null : wx.showModal;
  if (typeof modal !== 'function') return Promise.resolve(false);
  return new Promise((resolve) => {
    modal({
      title,
      success(result) {
        resolve(Boolean(result && result.confirm));
      },
      fail() {
        resolve(false);
      },
    });
  });
}

Page({
  data: {
    error: '',
    style: '',
    t: {},
    media: [],
    keyLabels: [],
    keyIndex: 0,
    packages: [],
    packageIndex: 0,
    packageName: '',
    installing: false,
    adb: '',
    shell: '',
  },

  onLoad(query) {
    oih.ready(query).then(
      () => {
        const t = device.localize(oih, TEXTS);
        const zh = String(oih.locale || '').toLowerCase().startsWith('zh');
        this.setData({
          error: '',
          style: oih.themeStyle(),
          t,
          media: api.MEDIA.map((item) => ({ key: item.key, label: t[item.id] })),
          keyLabels: keys.map((item) => `${item.code}  ${zh ? item.zh || item.en : item.en}`),
        });
        oih.ui.setTitle(t.title).catch(() => {});
        this.loadPackages();
      },
      (error) => this.setData({ error: error.message }),
    );
  },

  fail(error) {
    oih.ui.toast(error.message || String(error), { error: true });
  },

  key(code) {
    const command = api.keyCommand(code);
    return device.requestDevice(oih, command.path, command.query).catch((error) => this.fail(error));
  },

  shellCommand(cmd) {
    const text = String(cmd || '').trim();
    if (!text) return Promise.resolve();
    const command = api.shellCommand(text);
    return device.requestDevice(oih, command.path, command.query).catch((error) => {
      this.fail(error);
      throw error;
    });
  },

  onVolume(event) {
    this.key(event.currentTarget.dataset.key);
  },

  onMedia(event) {
    this.key(event.currentTarget.dataset.key);
  },

  onKeyPick(event) {
    const keyIndex = Number(event.detail.value);
    this.setData({ keyIndex });
    this.key(keys[keyIndex].code);
  },

  onScreen() {
    wx.navigateTo({ url: '/pages/screen/screen' });
  },

  onPowerOff() {
    ask(this.data.t.powerOff).then((ok) => {
      if (ok) this.shellCommand('shutdown');
    });
  },

  onRestart() {
    ask(this.data.t.restart).then((ok) => {
      if (ok) this.shellCommand('reboot');
    });
  },

  onBluetoothOn() {
    this.shellCommand('settings put global bluetooth_on 1').then(() => this.shellCommand('svc bluetooth enable'));
  },

  onBluetoothOff() {
    this.shellCommand('settings put global bluetooth_on 0').then(() => this.shellCommand('svc bluetooth disable'));
  },

  onBluetoothStatus() {
    const command = api.shellCommand('settings get global bluetooth_on');
    device.requestDevice(oih, command.path, command.query).then(
      (result) => {
        let data = result.data;
        if (typeof data === 'string') {
          try {
            data = JSON.parse(data);
          } catch (error) {
            oih.ui.toast(data);
            return;
          }
        }
        oih.ui.toast(String(data && data.result != null ? data.result : data).trim());
      },
      (error) => this.fail(error),
    );
  },

  loadPackages() {
    return device.readJson(oih, '/list-packages', 7000).then(
      (body) => {
        const result = body.result;
        const packages = Array.isArray(result) ? result.map((item) => String(item)).sort() : [];
        const packageName = packages.includes(this.data.packageName) ? this.data.packageName : '';
        this.setData({
          packages,
          packageName,
          packageIndex: Math.max(0, packages.indexOf(packageName)),
        });
      },
      (error) => this.fail(error),
    );
  },

  onPackage(event) {
    const packageIndex = Number(event.detail.value);
    this.setData({ packageIndex, packageName: this.data.packages[packageIndex] || '' });
  },

  onRefreshPackages() {
    this.loadPackages();
  },

  onUninstall() {
    const packageName = this.data.packageName;
    if (!packageName) return;
    ask(this.data.t.uninstallTitle).then((ok) => {
      if (!ok) return;
      const command = api.uninstallCommand(packageName);
      device.requestDevice(oih, command.path, command.query).then(
        () => this.loadPackages(),
        (error) => this.fail(error),
      );
    });
  },

  onInstall() {
    if (this.data.installing) return;
    const choose = wx.chooseMessageFile;
    const upload = wx.uploadFile;
    if (typeof choose !== 'function' || typeof upload !== 'function') {
      oih.ui.toast(this.data.t.unsupported, { error: true });
      return;
    }
    choose({
      count: 1,
      type: 'file',
      success: (picked) => {
        const file = picked.tempFiles && picked.tempFiles[0];
        if (!file || !file.path) return;
        this.setData({ installing: true });
        upload({
          url: oih.device.url('/install-apk'),
          filePath: file.path,
          name: 'android.apk',
          success: (result) => {
            this.setData({ installing: false });
            oih.ui.toast(String(result.data || ''));
            this.loadPackages();
          },
          fail: (error) => {
            this.setData({ installing: false });
            this.fail(error.errMsg ? new Error(error.errMsg) : error);
          },
        });
      },
    });
  },

  onAdbChip(event) {
    this.runAdb(event.currentTarget.dataset.cmd);
  },

  onAdbInput(event) {
    this.setData({ adb: event.detail.value });
  },

  onShellInput(event) {
    this.setData({ shell: event.detail.value });
  },

  onRunAdb() {
    this.runAdb(this.data.adb);
  },

  onRunShell() {
    this.shellCommand(this.data.shell);
  },

  runAdb(cmd) {
    const text = String(cmd || '').trim();
    if (!text) return;
    const command = api.adbCommand(text);
    device.requestDevice(oih, command.path, command.query).catch((error) => this.fail(error));
  },

  onDetails() {
    oih.ui.showDeviceInfo().catch((error) => this.fail(error));
  },
});
