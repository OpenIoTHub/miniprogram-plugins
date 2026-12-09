const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const ezsp = require('../../utils/libs/protocols/ezsp/ezsp.js');
const zcl = require('../../utils/libs/protocols/ezsp/zcl.js');
const zdo = require('../../utils/libs/protocols/ezsp/zdo.js');

const texts = {
  looking: { en: 'Looking for serial ports…', zh: '正在查找串口…' },
  none: { en: 'No port was listed. Type the name the gateway uses.', zh: '没有列出串口。请填写网关上的串口名。' },
  pick: { en: 'Choose the coordinator. The link is reset at 115200.', zh: '选择协调器。链路按 115200 复位。' },
  placeholder: { en: '/dev/ttyUSB0', zh: '/dev/ttyUSB0' },
  open: { en: 'Open', zh: '打开' },
  waiting: { en: 'Waiting for the coordinator…', zh: '正在等待协调器…' },
  live: { en: 'The coordinator answered.', zh: '协调器已应答。' },
  form: { en: 'Form a network on channel 15', zh: '在 15 信道组网' },
  permit: { en: 'Allow joining for 3 minutes', zh: '允许加入 3 分钟' },
  closeJoin: { en: 'Stop joining', zh: '停止加入' },
  toggle: { en: 'Toggle', zh: '开关' },
};
const networkText = {
  0: { en: 'No network', zh: '没有网络' },
  1: { en: 'Joining', zh: '正在加入' },
  2: { en: 'Joined', zh: '已加入' },
  3: { en: 'Joined, no parent', zh: '已加入，没有父节点' },
  4: { en: 'Leaving', zh: '正在离开' },
};
const tOf = () => Object.fromEntries(Object.entries(texts).map(([key, value]) => [key, oih.localize(value)]));

function detail(port) {
  const parts = [];
  if (port.description) parts.push(port.description);
  if (port.vid && port.pid) parts.push(String(port.vid) + ':' + String(port.pid));
  return parts.join(' · ');
}

Page({
  data: { style: '', locale: 'en', t: {}, status: '', error: '', ports: [], devices: [], manual: false, name: '', busy: false, state: null },
  onLoad(query) {
    oih.ready(query).then(() => {
      this.setData({ style: oih.themeStyle(), locale: oih.locale || 'en', t: tOf(), status: tOf().looking });
      this.link = linkClient.of(oih.context);
      this.devices = [];
      this.link.config.get('devices').then((saved) => {
        if (!Array.isArray(saved)) return;
        this.devices = saved;
        this.setData({ devices: saved });
      }).catch(() => {});
      return this.link.serial.list();
    }).then((ports) => {
      const list = (ports || []).map((port) => ({ name: port.name, detail: detail(port) }));
      this.setData({
        ports: list,
        manual: list.length === 0,
        status: list.length ? this.data.t.pick : this.data.t.none,
      });
    }).catch(() => this.setData({ manual: true, status: this.data.t.none }));
  },
  onUnload() {
    this.stop();
  },
  onName(event) {
    this.setData({ name: event.detail.value });
  },
  onPort(event) {
    this.open(event.currentTarget.dataset.name);
  },
  onOpen() {
    this.open(this.data.name);
  },
  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.port) this.port.close();
    this.port = null;
  },
  open(name) {
    if (!name) return;
    this.stop();
    this.setData({ busy: true, error: '', status: this.data.t.waiting });
    this.ncp = ezsp.createController();
    this.saw = false;
    this.link.serial.open(name, { baudRate: 115200 }).then((port) => {
      this.port = port;
      port.onMessage((event) => this.onBytes(event.message));
      port.onClose(() => {
        if (!this.saw) this.setData({ busy: false, error: 'the port closed' });
      });
      port.write(this.ncp.rst());
      this.timer = setTimeout(() => {
        if (!this.saw) this.setData({ busy: false, error: 'the coordinator did not answer' });
      }, 3000);
    }).catch((error) => this.setData({ busy: false, error: error.message }));
  },
  onBytes(message) {
    const chunk = message instanceof Uint8Array ? message : new Uint8Array(message);
    const events = this.ncp.push(chunk);
    for (let i = 0; i < events.length; i++) {
      const item = events[i];
      if (item.reply && this.port) this.port.write(item.reply);
      if (item.frame.type === 'rstack') {
        this.saw = true;
        this.port.write(this.ncp.version(8));
        this.setData({ status: 'ASH ' + item.frame.version + ', reset 0x' + (item.frame.code || 0).toString(16) });
      }
      if (item.version) {
        this.saw = true;
        if (this.timer) clearTimeout(this.timer);
        this.setData({ status: this.data.t.live + ' EZSP ' + item.version.protocol });
        this.port.write(this.ncp.command(ezsp.NETWORK_INIT, ezsp.networkInit()));
      }
      if (item.ezsp) this.onEzsp(item.ezsp);
    }
  },
  onEzsp(frame) {
    if (frame.frameId === ezsp.NETWORK_INIT || frame.frameId === ezsp.STACK_STATUS) {
      this.port.write(this.ncp.command(ezsp.NETWORK_STATE));
      return;
    }
    if (frame.frameId === ezsp.NETWORK_STATE && frame.params.length) {
      const state = frame.params[0];
      const label = networkText[state];
      this.setData({ busy: false, state: state, status: label ? oih.localize(label) : 'state ' + state });
      return;
    }
    if (frame.frameId === ezsp.INCOMING_MESSAGE) {
      this.onIncoming(frame.params);
      return;
    }
    if (frame.frameId === ezsp.FORM_NETWORK || frame.frameId === ezsp.PERMIT_JOINING) {
      const status = ezsp.statusOf(frame.params);
      if (status === 0) this.port.write(this.ncp.command(ezsp.NETWORK_STATE));
      else this.setData({ busy: false, error: '0x' + status.toString(16) });
    }
  },
  onIncoming(params) {
    const message = ezsp.incomingMessage(params);
    if (!message || message.profileId !== ezsp.ZDO_PROFILE || message.clusterId !== zdo.DEVICE_ANNOUNCE) return;
    const device = zdo.deviceAnnounce(message.message);
    if (!device) return;
    const list = (this.devices || []).filter((item) => item.eui !== device.eui);
    list.push({ eui: device.eui, nwk: device.nwk });
    this.devices = list;
    this.setData({ devices: list });
    this.link.config.set('devices', list).catch(() => {});
  },
  onToggle(event) {
    const nwk = Number(event.currentTarget.dataset.nwk);
    if (!this.port || !this.ncp) return;
    this.zclSeq = ((this.zclSeq || 0) + 1) & 0xff;
    const payload = zcl.onOff(zcl.TOGGLE, this.zclSeq);
    this.port.write(this.ncp.command(
      ezsp.SEND_UNICAST,
      ezsp.sendUnicast(nwk, ezsp.HA_PROFILE, zcl.ON_OFF, 1, 1, this.zclSeq, payload, this.zclSeq),
    ));
  },
  onForm() {
    const stamp = Date.now() >>> 0;
    const extended = new Uint8Array(8);
    let value = stamp;
    for (let i = 0; i < 8; i++) {
      extended[i] = value & 0xff;
      value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    }
    extended[0] |= 1;
    this.setData({ busy: true, error: '' });
    this.port.write(this.ncp.command(ezsp.FORM_NETWORK, ezsp.networkParameters({
      extendedPanId: extended,
      panId: (stamp & 0xfffe) | 1,
      channel: 15,
      txPower: 8,
    })));
  },
  onPermit() {
    this.setData({ busy: true, error: '' });
    this.port.write(this.ncp.command(ezsp.PERMIT_JOINING, ezsp.permitJoining(180)));
  },
  onCloseJoin() {
    this.setData({ busy: true, error: '' });
    this.port.write(this.ncp.command(ezsp.PERMIT_JOINING, ezsp.permitJoining(0)));
  },
});
