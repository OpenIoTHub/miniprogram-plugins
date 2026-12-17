'use strict';

const linkClient = require('../utils/link.js');
const ezsp = require('../utils/libs/protocols/ezsp/ezsp.js');
const zcl = require('../utils/libs/protocols/ezsp/zcl.js');
const devices = require('../utils/libs/protocols/ezsp/devices.js');
const znp = require('../utils/libs/protocols/znp/frame.js');
const deconz = require('../utils/libs/protocols/deconz/frame.js');

const DEVICES = 'devices';

async function loadSavedDevices(link) {
  let record = link.device ? await link.devices.get(link.device).catch(() => null) : null;
  if (!record) {
    const all = await link.devices.list().catch(() => []);
    record = all[0] || null;
  }
  let list = null;
  if (record) {
    list = await link.config.device(record.id).get(DEVICES).catch(() => null);
  }
  if (!Array.isArray(list)) {
    list = await link.config.get(DEVICES).catch(() => null);
  }
  return { record, list: Array.isArray(list) ? list : [] };
}

function openCoordinator(link, endpoint, record) {
  return new Promise((resolve, reject) => {
    const hints = (record && record.hints) || {};
    const txt = endpoint.txt || {};
    const host = hints.host || txt['ha.host'] || endpoint.remoteHost || (endpoint.host && endpoint.host !== '127.0.0.1' ? endpoint.host : '');
    const portNum = Number(hints.port || txt['ha.port'] || endpoint.remotePort || endpoint.port) || 0;
    const serialName = hints.serial || txt['ha.serial'] || '';
    const baud = Number(hints.baud) || 115200;

    let transport = null;
    let settled = false;
    let radio = null;
    const ncp = ezsp.createController();
    const znpParser = znp.createParser();
    const deconzParser = deconz.createParser();
    let znpReady = false;
    let deconzSeq = 1;
    let zclSeq = 1;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { if (transport) transport.close(); } catch (_) {}
        reject(new Error('Timed out initializing Zigbee coordinator.'));
      }
    }, 9000);

    function done() {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        radio,
        sendZcl(nwk, ep, cluster, payload) {
          zclSeq = (zclSeq + 1) & 0xff;
          payload[1] = zclSeq;
          if (radio === 'znp') {
            transport.write(znp.dataRequest(nwk, ep || 1, 1, cluster, payload[1], payload));
          } else if (radio === 'deconz') {
            deconzSeq = (deconzSeq + 1) & 0xff;
            transport.write(deconz.apsRequest(deconzSeq, nwk, ep || 1, 1, cluster, payload));
          } else {
            transport.write(
              ncp.command(
                ezsp.SEND_UNICAST,
                ezsp.sendUnicast(nwk, ezsp.HA_PROFILE, cluster, 1, ep || 1, payload[1], payload, payload[1]),
              ),
            );
          }
        },
        permitJoin(seconds) {
          if (radio === 'znp') transport.write(znp.permitJoin(seconds));
          else if (radio === 'ezsp') transport.write(ncp.command(ezsp.PERMIT_JOINING, ezsp.permitJoining(seconds)));
        },
        close() {
          try { if (transport) transport.close(); } catch (_) {}
        },
      });
    }

    function onBytes(chunk) {
      const data = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
      if (radio === 'znp' || !radio) {
        const frames = znpParser.push(data);
        if (frames.length) {
          radio = 'znp';
          for (let i = 0; i < frames.length; i++) {
            const name = znp.nameOf(frames[i]);
            if (name === 'ping' && !znpReady) {
              znpReady = true;
              transport.write(znp.startup(100));
              setTimeout(done, 400);
            }
          }
          return;
        }
      }
      if (radio === 'deconz' || !radio) {
        const frames = deconzParser.push(data);
        if (frames.length) {
          radio = 'deconz';
          done();
          return;
        }
      }
      if (radio === 'ezsp' || !radio) {
        const events = ncp.push(data);
        for (let i = 0; i < events.length; i++) {
          const ev = events[i];
          if (ev.reply) transport.write(ev.reply);
          if (ev.send) transport.write(ev.send);
          if (ev.type === 'reset') {
            radio = 'ezsp';
            transport.write(ncp.version(ezsp.PROTOCOL));
          } else if (ev.type === 'frame' && ev.id === ezsp.VERSION) {
            transport.write(ncp.command(ezsp.NETWORK_INIT, ezsp.networkInit()));
          } else if (ev.type === 'frame' && ev.id === ezsp.NETWORK_INIT) {
            done();
          }
        }
      }
    }

    function probe() {
      transport.write(ncp.rst());
      setTimeout(() => {
        if (!radio && !settled) transport.write(znp.ping());
      }, 1500);
      setTimeout(() => {
        if (!radio && !settled) transport.write(deconz.versionRequest(1));
      }, 3000);
    }

    if (serialName) {
      link.serial.open(serialName, { baudRate: baud }).then((p) => {
        transport = p;
        p.onData(onBytes);
        p.onError((err) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(err);
          }
        });
        probe();
      }).catch((err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });
    } else if (host && portNum > 0) {
      const sock = link.tcp.connect({ host, port: portNum });
      transport = sock;
      sock.onConnect(() => probe());
      sock.onMessage((ev) => onBytes(new Uint8Array(ev.message)));
      sock.onError((err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error((err && err.errMsg) || 'Zigbee TCP connection failed.'));
        }
      });
    } else {
      clearTimeout(timer);
      reject(new Error('No Zigbee coordinator serial port or TCP address is configured.'));
    }
  });
}

function findDevice(list, ref) {
  const wanted = String(ref || '').trim().toLowerCase();
  const found = list.find(
    (d) =>
      String(d.eui || '').toLowerCase() === wanted ||
      String(d.eui || '').toLowerCase().endsWith(wanted) ||
      String(d.nwk) === wanted ||
      String(d.name || '').toLowerCase() === wanted,
  );
  if (!found) throw new Error('No Zigbee device "' + ref + '". Call zigbee_list_devices first.');
  return found;
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  const link = linkClient.of({ link: endpoint.link });
  if (!link.available) throw new Error('Zigbee gateway requires an OpenIoTHub link runtime.');
  const { record, list } = await loadSavedDevices(link);

  if (name === 'list_devices') {
    return {
      devices: list.map((d) => ({
        eui: d.eui,
        nwk: d.nwk,
        endpoint: d.endpoint || 1,
        name: d.name || d.eui.slice(-4),
        entities: devices.entitiesOf(d).map((e) => ({ entity_id: e.entityId, domain: e.domain, state: e.state })),
      })),
    };
  }
  const coord = await openCoordinator(link, endpoint, record);
  try {
    if (name === 'set_power') {
      const dev = findDevice(list, args.target);
      const on = args.on === true;
      coord.sendZcl(dev.nwk, dev.endpoint || 1, zcl.ON_OFF, zcl.onOff(on ? zcl.ON : zcl.OFF, 0));
      await new Promise((r) => setTimeout(r, 200));
      return { eui: dev.eui, on: on };
    }
    if (name === 'set_brightness') {
      const dev = findDevice(list, args.target);
      const level = Math.round((args.brightness * 254) / 255);
      coord.sendZcl(dev.nwk, dev.endpoint || 1, zcl.LEVEL, zcl.moveToLevel(level, 0));
      await new Promise((r) => setTimeout(r, 200));
      return { eui: dev.eui, brightness: args.brightness };
    }
    if (name === 'permit_join') {
      const seconds = typeof args.seconds === 'number' ? args.seconds : 180;
      coord.permitJoin(seconds);
      await new Promise((r) => setTimeout(r, 200));
      return { permit_join_seconds: seconds };
    }
    throw new Error('Unknown tool "' + name + '".');
  } finally {
    coord.close();
  }
}

module.exports = { call };
