const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const ezsp = require('../../utils/libs/protocols/ezsp/ezsp.js');
const znp = require('../../utils/libs/protocols/znp/frame.js');
const deconz = require('../../utils/libs/protocols/deconz/frame.js');
const zcl = require('../../utils/libs/protocols/ezsp/zcl.js');
const zdo = require('../../utils/libs/protocols/ezsp/zdo.js');
const devices = require('../../utils/libs/protocols/ezsp/devices.js');
const entities = require('../../utils/libs/entities/index.js');
const records = require('../../utils/libs/records/records.js');

const DEVICES = 'devices';
const NETWORK = 'network';
// Older versions kept one network per account; the first coordinator record to get a device list claims it.
const CLAIMED = 'devicesRecord';
const KEYS = [['host', 'port'], ['serial']];

const texts = {
  looking: { en: 'Looking for serial ports…', zh: '正在查找串口…' },
  none: { en: 'No port was listed. Type the name the gateway uses.', zh: '没有列出串口。请填写网关上的串口名。' },
  pick: { en: 'Choose the coordinator. The link is reset at 115200.', zh: '选择协调器。链路按 115200 复位。' },
  network: { en: 'Open the coordinator on the network', zh: '打开网络上的协调器' },
  znpStart: { en: 'Start the Z-Stack network', zh: '启动 Z-Stack 网络' },
  deconzJoin: { en: 'Form or join on the ConBee', zh: '在 ConBee 上组网或加入' },
  placeholder: { en: '/dev/ttyUSB0', zh: '/dev/ttyUSB0' },
  open: { en: 'Open', zh: '打开' },
  waiting: { en: 'Waiting for the coordinator…', zh: '正在等待协调器…' },
  live: { en: 'The coordinator answered.', zh: '协调器已应答。' },
  oldFirmware: {
    en: 'The coordinator firmware speaks EZSP {v}. Update it to EmberZNet 7.4 or later (EZSP 14).',
    zh: '协调器固件是 EZSP {v}。请升级到 EmberZNet 7.4 或更新版本（EZSP 14）。',
  },
  form: { en: 'Form a network on channel 15', zh: '在 15 信道组网' },
  permit: { en: 'Allow joining for 3 minutes', zh: '允许加入 3 分钟' },
  closeJoin: { en: 'Stop joining', zh: '停止加入' },
  saved: { en: ', key saved', zh: '，密钥已保存' },
  remember: { en: 'Add to my devices', zh: '添加到我的设备' },
  remembered: { en: 'In my devices', zh: '已在我的设备中' },
  added: { en: 'Added to my devices', zh: '已加入我的设备' },
};
const networkText = {
  0: { en: 'No network', zh: '没有网络' },
  1: { en: 'Joining', zh: '正在加入' },
  2: { en: 'Joined', zh: '已加入' },
  3: { en: 'Joined, no parent', zh: '已加入，没有父节点' },
  4: { en: 'Leaving', zh: '正在离开' },
};
const tOf = () => Object.fromEntries(Object.entries(texts).map(([key, value]) => [key, oih.localize(value)]));

function discoveredPort() {
  const txt = (oih.endpoint && oih.endpoint.txt) || {};
  if (txt['ha.source'] !== 'serial' || !txt['ha.serial']) return null;
  return { name: txt['ha.serial'], vid: txt['ha.vid'], pid: txt['ha.pid'] };
}

function networkTarget() {
  const endpoint = oih.endpoint || {};
  const txt = endpoint.txt || {};
  if (txt['ha.source'] === 'serial') return null;
  let host = txt['ha.host'] || endpoint.remoteHost || '';
  if (!host && endpoint.host && endpoint.host !== '127.0.0.1') host = endpoint.host;
  if (!host) return null;
  return { host, port: ezsp.socketPort(endpoint.remotePort) };
}

function hexBytes(bytes) {
  return Array.from(bytes).map((value) => value.toString(16).padStart(2, '0')).join('');
}

function baudOf(port) {
  const vid = String(port.vid || '').toLowerCase();
  const pid = String(port.pid || '').toLowerCase();
  if (vid === '1cf1' && pid === '0030') return 38400;
  return 115200;
}

function detail(port) {
  const parts = [];
  if (port.description) parts.push(port.description);
  if (port.vid && port.pid) parts.push(String(port.vid) + ':' + String(port.pid));
  return parts.join(' · ');
}

Page({
  data: { style: '', locale: 'en', t: {}, status: '', error: '', ports: [], groups: [], manual: false, name: '', network: '', radio: '', busy: false, state: null, deconzState: '', joined: false, canRemember: false, remembered: false },
  onLoad(query) {
    oih.ready(query).then(() => {
      this.setData({ style: oih.themeStyle(), locale: oih.locale || 'en', t: tOf(), status: tOf().looking });
      this.link = linkClient.of(oih.context);
      this.models = {};
      this.ports = {};
      this.store = entities.createStore();
      this.view = entities.attach(this, this.store, { locale: oih.locale || 'en' });
      this.store.handle((call) => this.onCall(call));
      this.target = networkTarget();
      if (this.target) this.setData({ network: this.target.host + ':' + this.target.port });
      return this.findRecord();
    }).then(() => {
      this.loadModels().then((saved) => {
        if (!Array.isArray(saved)) return;
        saved.forEach((item) => {
          if (!item || !item.eui) return;
          const model = devices.blank(item.eui, item.nwk);
          ['on', 'level', 'hue', 'sat', 'temperature', 'humidity', 'occupancy', 'alarm', 'power', 'endpoint'].forEach((key) => {
            if (item[key] !== undefined) model[key] = item[key];
          });
          this.models[item.eui] = model;
          this.refresh(model);
        });
      }).catch(() => {});
      const canSerial = typeof this.link.supports !== 'function' || this.link.supports('serial') === true;
      return canSerial ? this.link.serial.list() : [];
    }).then((ports) => {
      (ports || []).forEach((port) => (this.ports[port.name] = port));
      const list = (ports || []).map((port) => ({ name: port.name, detail: detail(port), baud: baudOf(port) }));
      this.setData({
        ports: list,
        manual: list.length === 0,
        status: list.length ? this.data.t.pick : this.data.t.none,
      });
      const chosen = discoveredPort() || this.recordPort();
      if (chosen) this.open(chosen.name, baudOf(chosen));
    }).catch(() => this.setData({ manual: true, status: this.data.t.none }));
  },
  /** The record of this coordinator: the one the launch was opened from, or the one of its address or serial port. */
  findRecord() {
    const port = discoveredPort();
    const hints = this.target ? { host: this.target.host, port: this.target.port } : port ? { serial: port.name } : {};
    return records
      .find(this.link, hints, KEYS)
      .then((record) => this.useRecord(record))
      .catch(() => null);
  },
  useRecord(record) {
    this.record = record || null;
    this.setData({ remembered: !!record, canRemember: !record && !!this.answered && this.link.available });
  },
  /** A launch from the record of a serial coordinator opens that port. */
  recordPort() {
    const hints = (this.record && this.record.hints) || {};
    if (!hints.serial || this.target) return null;
    return { name: hints.serial, vid: hints.vid, pid: hints.pid };
  },
  /** Where the values of this network live: with the coordinator's record, else for the whole account. */
  scope() {
    return this.record ? this.link.config.device(this.record.id) : this.link.config;
  },
  loadModels() {
    if (!this.record) return this.link.config.get(DEVICES);
    const id = this.record.id;
    return this.link.config.get(CLAIMED).then((claimed) =>
      records.deviceValue(this.link, this.record, DEVICES, { key: DEVICES, matches: () => !claimed || claimed === id }).then((list) => {
        if (list && !claimed) this.link.config.set(CLAIMED, id).catch(() => null);
        return list;
      }),
    );
  },
  markAnswered() {
    this.saw = true;
    if (this.answered) return;
    this.answered = true;
    this.setData({ canRemember: !this.record && this.link.available });
  },
  /** Where the open coordinator is, as the hints of its record. */
  hints() {
    const txt = (oih.endpoint && oih.endpoint.txt) || {};
    if (this.where && this.where.serial) return this.where;
    return {
      mdnsType: (oih.endpoint && oih.endpoint.mdnsType) || '',
      instance: txt['ha.name'] || '',
      host: this.where ? this.where.host : '',
      port: this.where ? this.where.port : 0,
    };
  },
  onRemember() {
    if (!this.where) return;
    const endpoint = oih.endpoint || {};
    const name = (oih.context.match !== 'setup' && endpoint.name) || `Zigbee ${this.where.serial || this.where.host}`;
    records
      .remember(this.link, { name, hints: this.hints(), keys: KEYS })
      .then(({ record }) => {
        this.useRecord(record);
        const config = this.link.config.device(record.id);
        const list = Object.keys(this.models).map((eui) => this.models[eui]);
        return Promise.all([
          config.set(DEVICES, list),
          this.network && this.network.key ? config.set(NETWORK, this.networkValue()) : null,
          this.link.config.get(CLAIMED).then((claimed) => (claimed ? null : this.link.config.set(CLAIMED, record.id))),
        ]);
      })
      .then(() => oih.ui.toast(this.data.t.added))
      .catch((error) => oih.ui.toast(error.message, { error: true }));
  },
  onUnload() {
    if (this.view) this.view.detach();
    this.stop();
  },
  onEntityCall(event) {
    entities.handleCall(this.store, event).catch((error) => this.setData({ error: error.message }));
  },
  onName(event) {
    this.setData({ name: event.detail.value });
  },
  onPort(event) {
    const baud = Number(event.currentTarget.dataset.baud);
    this.open(event.currentTarget.dataset.name, baud || 115200);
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
  prepare() {
    this.stop();
    this.setData({ busy: true, error: '', status: this.data.t.waiting });
    this.ncp = ezsp.createController();
    this.radio = 'ezsp';
    this.znpParser = null;
    this.deconzParser = null;
    this.saw = false;
    this.answered = false;
    this.keyAsked = false;
    if (this.data.canRemember) this.setData({ canRemember: false });
  },
  watch() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.probe(), this.radio === 'ezsp' ? 2000 : 1500);
  },
  probe() {
    if (this.saw || !this.port) return;
    if (this.radio === 'ezsp') {
      this.radio = 'znp';
      this.znpParser = znp.createParser();
      this.port.write(znp.ping());
      this.watch();
      return;
    }
    if (this.radio === 'znp') {
      this.radio = 'deconz';
      this.deconzParser = deconz.createParser();
      this.port.write(deconz.versionRequest(1));
      this.watch();
      return;
    }
    this.setData({ busy: false, error: 'the coordinator did not answer' });
  },
  onZnpStart() {
    if (this.port) this.port.write(znp.startup(100));
  },
  onDeconzJoin() {
    this.deconzSeq = ((this.deconzSeq || 1) + 1) & 0xff;
    if (this.port) this.port.write(deconz.changeNetwork(this.deconzSeq, 2));
  },
  onNetwork() {
    if (!this.target) return;
    this.prepare();
    this.where = { host: this.target.host, port: this.target.port };
    const socket = this.link.tcp(this.target.host, this.target.port);
    this.port = socket;
    socket.onMessage((event) => this.onBytes(event.message));
    socket.onError((event) => {
      if (!this.saw) this.setData({ busy: false, error: (event && event.errMsg) || 'the coordinator did not connect' });
    });
    socket.onClose(() => {
      if (!this.saw) this.setData({ busy: false, error: 'the connection closed' });
    });
    socket.onConnect(() => {
      socket.write(this.ncp.rst());
      this.watch();
    });
  },
  open(name, baud) {
    if (!name) return;
    this.prepare();
    const listed = this.ports[name] || {};
    this.where = { serial: name, vid: listed.vid || '', pid: listed.pid || '' };
    this.link.serial.open(name, { baudRate: baud || 115200 }).then((port) => {
      this.port = port;
      port.onMessage((event) => this.onBytes(event.message));
      port.onClose(() => {
        if (!this.saw) this.setData({ busy: false, error: 'the port closed' });
      });
      port.write(this.ncp.rst());
      this.watch();
    }).catch((error) => this.setData({ busy: false, error: error.message }));
  },
  onDeconz(chunk) {
    const frames = this.deconzParser.push(chunk);
    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i];
      if (frame.command === deconz.STATE_CHANGED) {
        this.onDeconzState(frame);
        continue;
      }
      if (frame.command === deconz.DATA_INDICATION && frame.status === 0) {
        const message = deconz.indication(frame.payload);
        if (message) this.applyMessage(message.source, message.sourceEndpoint, message.profile, message.cluster, message.asdu);
        continue;
      }
      if (frame.command === deconz.READ_PARAMETER && frame.status === 0) {
        this.onDeconzParameter(deconz.parameter(frame.payload));
        continue;
      }
      if (frame.command === deconz.DEVICE_STATE || frame.command === deconz.CHANGE_NETWORK) {
        if (frame.status === 0) this.onDeconzState(frame);
        continue;
      }
      if (frame.command !== deconz.VERSION || frame.status !== 0) continue;
      const info = deconz.firmware(frame.payload);
      if (!info) continue;
      this.markAnswered();
      if (this.timer) clearTimeout(this.timer);
      const word = ((info.major << 24) | (info.minor << 16) | (info.platform << 8)) >>> 0;
      this.setData({ busy: false, radio: 'deconz', status: 'deCONZ ' + word.toString(16) });
      this.deconzSeq = 2;
      this.port.write(deconz.deviceState(this.deconzSeq));
    }
  },
  onDeconzState(frame) {
    if (!frame.payload.length) return;
    const name = deconz.networkState(frame.payload[0]);
    this.setData({ deconzState: name, status: 'deCONZ ' + name });
    if (name === 'connected') this.fetchDeconzKey();
    if (frame.payload[0] & 0x08) {
      this.deconzSeq = ((this.deconzSeq || 1) + 1) & 0xff;
      this.port.write(deconz.readData(this.deconzSeq));
    }
  },
  onZnp(chunk) {
    const frames = this.znpParser.push(chunk);
    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i];
      if (frame.subsystem !== 1 && frame.subsystem !== znp.ZDO && frame.subsystem !== znp.AF) continue;
      if (frame.command === znp.PING) {
        this.markAnswered();
        this.port.write(znp.version());
        this.setData({ status: 'ZNP' });
      }
      if (frame.command === znp.VERSION) {
        const info = znp.versionInfo(frame.data);
        if (!info) continue;
        this.markAnswered();
        if (this.timer) clearTimeout(this.timer);
        this.setData({ busy: false, radio: 'znp', status: 'ZNP ' + info.major + '.' + info.minor + '.' + info.maint });
        this.port.write(znp.registerEndpoint());
        this.port.write(znp.startup(100));
      }
      if (frame.subsystem === znp.ZDO && frame.command === znp.STARTUP && frame.data.length) {
        const name = znp.STARTUP_STATUS[frame.data[0]] || String(frame.data[0]);
        this.setData({ status: 'ZNP ' + name });
      }
      if (frame.subsystem === znp.ZDO && frame.command === znp.STATE && frame.data.length) {
        const name = znp.DEVICE_STATE[frame.data[0]] || String(frame.data[0]);
        this.setData({ status: 'ZNP ' + name });
        if (frame.data[0] === 6 || frame.data[0] === 7 || frame.data[0] === 9) {
          this.setData({ joined: true });
          this.fetchZnpKey();
        }
      }
      if (frame.subsystem === 1 && frame.command === znp.NV_READ) this.onNv(frame.data);
      if (frame.subsystem === znp.ZDO && frame.command === znp.PERMIT && frame.data.length) {
        this.setData({ busy: false, error: frame.data[0] === 0 ? '' : '0x' + frame.data[0].toString(16) });
      }
      if (frame.subsystem === znp.ZDO && frame.command === znp.ANNOUNCE) {
        const device = znp.announce(frame.data);
        if (!device) continue;
        this.ask(this.remember(device.eui, device.nwk));
      }
      if (frame.subsystem === znp.AF && frame.command === znp.INCOMING) {
        const message = znp.incoming(frame.data);
        if (message) this.applyMessage(message.source, message.sourceEndpoint, ezsp.HA_PROFILE, message.cluster, message.data);
      }
    }
  },
  onBytes(message) {
    const chunk = message instanceof Uint8Array ? message : new Uint8Array(message);
    if (this.radio === 'znp') {
      this.onZnp(chunk);
      return;
    }
    if (this.radio === 'deconz') {
      this.onDeconz(chunk);
      return;
    }
    const events = this.ncp.push(chunk);
    for (let i = 0; i < events.length; i++) {
      const item = events[i];
      if (item.reply && this.port) this.port.write(item.reply);
      if (item.send && this.port) this.port.write(item.send);
      if (item.frame.type === 'rstack') {
        this.markAnswered();
        this.port.write(this.ncp.version(ezsp.PROTOCOL));
        this.setData({ status: 'ASH ' + item.frame.version + ', reset 0x' + (item.frame.code || 0).toString(16) });
      }
      if (item.version) {
        this.markAnswered();
        if (this.timer) clearTimeout(this.timer);
        if (!item.version.supported) {
          this.setData({ status: this.data.t.oldFirmware.replace('{v}', item.version.protocol) });
          continue;
        }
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
      if (state === 2) this.fetchKey();
      else this.keyAsked = false;
      return;
    }
    if (frame.frameId === ezsp.EXPORT_KEY) {
      this.noteNetwork(ezsp.keyOf(frame.params));
      return;
    }
    if (frame.frameId === ezsp.GET_NETWORK_PARAMETERS) {
      this.noteNetwork(ezsp.networkOf(frame.params));
      return;
    }
    if (frame.frameId === ezsp.NETWORK_KEY_INFO) {
      this.noteNetwork(ezsp.networkKeyInfo(frame.params));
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
  fetchZnpKey() {
    if (this.keyAsked || !this.port) return;
    this.keyAsked = true;
    this.network = {};
    this.nvNext = 'key';
    this.port.write(znp.nvRead(znp.NV_ACTIVE_KEY, 0));
  },
  onNv(data) {
    const value = znp.nvValue(data);
    if (this.nvNext === 'key') {
      const key = znp.activeKey(value);
      if (key) this.noteNetwork({ status: 0, key: key.key, sequence: key.sequence });
      this.nvNext = 'pan';
      this.port.write(znp.nvRead(znp.NV_PAN_ID, 0));
      return;
    }
    if (this.nvNext === 'pan') {
      if (value && value.length >= 2) this.noteNetwork({ status: 0, panId: value[0] | (value[1] << 8) });
      this.nvNext = 'counter';
      this.port.write(znp.nvRead(znp.NV_NWK_KEY, 0));
      return;
    }
    const items = znp.keyItems(value);
    if (items) this.noteNetwork({ status: 0, frameCounter: items.frameCounter });
  },
  fetchDeconzKey() {
    if (this.keyAsked || !this.port) return;
    this.keyAsked = true;
    this.network = {};
    [deconz.PARAM_KEY, deconz.PARAM_PAN, deconz.PARAM_CHANNEL, deconz.PARAM_EXTENDED_PAN, deconz.PARAM_COUNTER].forEach((id) => {
      this.deconzSeq = ((this.deconzSeq || 1) + 1) & 0xff;
      this.port.write(deconz.readParameter(this.deconzSeq, id));
    });
  },
  onDeconzParameter(item) {
    if (!item) return;
    if (item.id === deconz.PARAM_KEY && item.value.length >= 16) {
      this.noteNetwork({ status: 0, key: hexBytes(item.value.subarray(0, 16)) });
    } else if (item.id === deconz.PARAM_PAN && item.value.length >= 2) {
      this.noteNetwork({ status: 0, panId: item.value[0] | (item.value[1] << 8) });
    } else if (item.id === deconz.PARAM_CHANNEL && item.value.length) {
      this.noteNetwork({ status: 0, channel: item.value[0] });
    } else if (item.id === deconz.PARAM_EXTENDED_PAN && item.value.length >= 8) {
      this.noteNetwork({ status: 0, extendedPanId: hexBytes(item.value.subarray(0, 8)) });
    } else if (item.id === deconz.PARAM_COUNTER && item.value.length >= 4) {
      const counter = (item.value[0] | (item.value[1] << 8) | (item.value[2] << 16) | (item.value[3] << 24)) >>> 0;
      this.noteNetwork({ status: 0, frameCounter: counter });
    }
  },
  fetchKey() {
    if (this.keyAsked || !this.port || !this.ncp) return;
    this.keyAsked = true;
    this.network = {};
    this.port.write(this.ncp.command(ezsp.EXPORT_KEY, ezsp.exportNetworkKey()));
    this.port.write(this.ncp.command(ezsp.GET_NETWORK_PARAMETERS));
    this.port.write(this.ncp.command(ezsp.NETWORK_KEY_INFO));
  },
  noteNetwork(part) {
    if (!part || part.status !== 0) return;
    this.network = this.network || {};
    Object.keys(part).forEach((key) => {
      if (key !== 'status') this.network[key] = part[key];
    });
    if (!this.network.key) return;
    this.scope().set(NETWORK, this.networkValue()).catch(() => {});
    if (this.data.status.indexOf(this.data.t.saved) < 0) {
      this.setData({ status: this.data.status + this.data.t.saved });
    }
  },
  networkValue() {
    return {
      key: this.network.key,
      sequence: this.network.sequence,
      frameCounter: this.network.frameCounter,
      panId: this.network.panId,
      channel: this.network.channel,
      extendedPanId: this.network.extendedPanId,
    };
  },
  remember(eui, nwk, endpoint) {
    let model = this.models[eui];
    if (!model) {
      model = devices.blank(eui, nwk);
      this.models[eui] = model;
    }
    model.nwk = nwk;
    if (endpoint) model.endpoint = endpoint;
    this.refresh(model);
    this.save();
    return model;
  },
  save() {
    const list = Object.keys(this.models).map((eui) => this.models[eui]);
    this.scope().set(DEVICES, list).catch(() => {});
  },
  refresh(model) {
    const wanted = devices.entitiesOf(model);
    const keep = {};
    this.store.setDevice({ deviceId: 'zb_' + model.eui, name: model.eui.slice(-4), manufacturer: 'Zigbee' });
    wanted.forEach((entity) => {
      keep[entity.entityId] = true;
      if (!this.store.get(entity.entityId)) this.store.add(entity);
      else this.store.update({ entityId: entity.entityId, state: entity.state, available: true, attributes: entity.attributes });
    });
    (model.shown || []).forEach((id) => {
      if (!keep[id]) this.store.remove(id);
    });
    model.shown = Object.keys(keep);
  },
  writeZcl(nwk, endpoint, cluster, payload) {
    if (!this.port) return;
    if (this.radio === 'znp') {
      this.port.write(znp.dataRequest(nwk, endpoint || 1, 1, cluster, payload[1], payload));
      return;
    }
    if (this.radio === 'deconz') {
      this.deconzSeq = ((this.deconzSeq || 1) + 1) & 0xff;
      this.port.write(deconz.apsRequest(this.deconzSeq, nwk, endpoint || 1, 1, cluster, payload));
      return;
    }
    if (!this.ncp) return;
    this.port.write(this.ncp.command(
      ezsp.SEND_UNICAST,
      ezsp.sendUnicast(nwk, ezsp.HA_PROFILE, cluster, 1, endpoint || 1, payload[1], payload, payload[1]),
    ));
  },
  sendCluster(model, cluster, payload) {
    this.zclSeq = ((this.zclSeq || 0) + 1) & 0xff;
    payload[1] = this.zclSeq;
    this.writeZcl(model.nwk, model.endpoint || 1, cluster, payload);
  },
  ask(model) {
    devices.READS.forEach((item) => {
      this.zclSeq = ((this.zclSeq || 0) + 1) & 0xff;
      this.writeZcl(model.nwk, model.endpoint || 1, item.cluster, zcl.read(item.attributes, this.zclSeq));
    });
  },
  applyMessage(nwk, endpoint, profile, cluster, bytes) {
    if (profile !== 0 && profile !== ezsp.HA_PROFILE) return;
    const frame = zcl.decode(bytes);
    const items = zcl.reports(frame).concat(zcl.readResponse(frame));
    if (!items.length) return;
    const found = Object.keys(this.models).map((key) => this.models[key]).find((item) => item.nwk === nwk);
    if (!found) return;
    found.endpoint = endpoint || found.endpoint;
    devices.apply(found, cluster, items);
    this.refresh(found);
    this.save();
  },
  onIncoming(params) {
    const message = ezsp.incomingMessage(params);
    if (!message) return;
    if (message.profileId === ezsp.ZDO_PROFILE && message.clusterId === zdo.DEVICE_ANNOUNCE) {
      const announced = zdo.deviceAnnounce(message.message);
      if (!announced) return;
      const model = this.remember(announced.eui, announced.nwk);
      this.ask(model);
      return;
    }
    if (message.profileId !== ezsp.HA_PROFILE) return;
    const frame = zcl.decode(message.message);
    const items = zcl.reports(frame).concat(zcl.readResponse(frame));
    if (!items.length) return;
    const found = Object.keys(this.models).map((key) => this.models[key]).find((item) => item.nwk === message.sender);
    if (!found) return;
    found.endpoint = message.sourceEndpoint || found.endpoint;
    devices.apply(found, message.clusterId, items);
    this.refresh(found);
    this.save();
  },
  modelOf(entityId) {
    const keys = Object.keys(this.models);
    for (let i = 0; i < keys.length; i++) {
      if (entityId.indexOf(keys[i]) >= 0) return this.models[keys[i]];
    }
    return null;
  },
  onCall(call) {
    const model = this.modelOf(call.entityId);
    if (!model) return Promise.reject(new Error('that device is not known'));
    const data = call.data || {};
    if (call.service === 'turn_off') {
      this.sendCluster(model, zcl.ON_OFF, zcl.onOff(zcl.OFF, 0));
      return Promise.resolve();
    }
    if (call.service === 'toggle') {
      this.sendCluster(model, zcl.ON_OFF, zcl.onOff(zcl.TOGGLE, 0));
      return Promise.resolve();
    }
    if (call.service === 'turn_on') {
      if (typeof data.brightness === 'number') {
        this.sendCluster(model, zcl.LEVEL, zcl.moveToLevel(Math.round((data.brightness * 254) / 255), 0));
      } else this.sendCluster(model, zcl.ON_OFF, zcl.onOff(zcl.ON, 0));
      if (Array.isArray(data.hs_color)) {
        this.sendCluster(model, zcl.COLOR, zcl.moveToHueSat(
          Math.round((data.hs_color[0] * 254) / 360),
          Math.round((data.hs_color[1] * 254) / 100),
          0,
        ));
      }
      return Promise.resolve();
    }
    return Promise.reject(new Error(call.service + ' is not supported'));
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
    if (this.radio === 'znp') this.port.write(znp.permitJoin(180));
    else this.port.write(this.ncp.command(ezsp.PERMIT_JOINING, ezsp.permitJoining(180)));
  },
  onCloseJoin() {
    this.setData({ busy: true, error: '' });
    if (this.radio === 'znp') this.port.write(znp.permitJoin(0));
    else this.port.write(this.ncp.command(ezsp.PERMIT_JOINING, ezsp.permitJoining(0)));
  },
});
