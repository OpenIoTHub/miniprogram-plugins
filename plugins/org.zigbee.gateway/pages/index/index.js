const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const ash = require('../../utils/libs/protocols/ezsp/ash.js');

const texts = {
  looking: { en: 'Looking for serial ports…', zh: '正在查找串口…' },
  none: { en: 'No port was listed. Type the name the gateway uses.', zh: '没有列出串口。请填写网关上的串口名。' },
  pick: { en: 'Choose the coordinator. The link is reset at 115200.', zh: '选择协调器。链路按 115200 复位。' },
  placeholder: { en: '/dev/ttyUSB0', zh: '/dev/ttyUSB0' },
  open: { en: 'Open', zh: '打开' },
  waiting: { en: 'Waiting for the coordinator…', zh: '正在等待协调器…' },
  live: { en: 'The coordinator answered.', zh: '协调器已应答。' },
};
const tOf = () => Object.fromEntries(Object.entries(texts).map(([key, value]) => [key, oih.localize(value)]));

function detail(port) {
  const parts = [];
  if (port.description) parts.push(port.description);
  if (port.vid && port.pid) parts.push(String(port.vid) + ':' + String(port.pid));
  return parts.join(' · ');
}

Page({
  data: { style: '', locale: 'en', t: {}, status: '', error: '', ports: [], manual: false, name: '', busy: false },
  onLoad(query) {
    oih.ready(query).then(() => {
      this.setData({ style: oih.themeStyle(), locale: oih.locale || 'en', t: tOf(), status: tOf().looking });
      this.link = linkClient.of(oih.context);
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
    this.host = ash.createHost();
    this.saw = false;
    this.link.serial.open(name, { baudRate: 115200 }).then((port) => {
      this.port = port;
      port.onMessage((event) => this.onBytes(event.message));
      port.onClose(() => {
        if (!this.saw) this.setData({ busy: false, error: 'the port closed' });
      });
      port.write(this.host.rst());
      this.timer = setTimeout(() => {
        if (!this.saw) this.setData({ busy: false, error: 'the coordinator did not answer' });
      }, 3000);
    }).catch((error) => this.setData({ busy: false, error: error.message }));
  },
  onBytes(message) {
    const chunk = message instanceof Uint8Array ? message : new Uint8Array(message);
    const events = this.host.push(chunk);
    for (let i = 0; i < events.length; i++) {
      const item = events[i];
      if (item.reply) this.port.write(item.reply);
      if (item.frame.type === 'rstack') {
        this.saw = true;
        this.port.write(this.host.version(8));
        this.setData({ status: 'ASH ' + item.frame.version + ', reset 0x' + (item.frame.code || 0).toString(16) });
      }
      if (item.ezsp) {
        this.saw = true;
        if (this.timer) clearTimeout(this.timer);
        this.setData({
          busy: false,
          status: this.data.t.live + ' EZSP ' + item.ezsp.protocol + ', stack ' + item.ezsp.stackVersion,
        });
      }
    }
  },
});
