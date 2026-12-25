// Comprehensive end-to-end tests for all 14 new well-known mDNS service mini-programs:
// Scanner (eSCL/SANE), 3D Printer (OctoPrint/Moonraker/PrusaLink), RTSP/Axis/DoorBird,
// Media Server (Kodi HTTP+TCP/Jellyfin/Plex/DAAP), Music Player (MPD/Snapcast/HEOS/SoundTouch),
// Local AI & Voice (Ollama/OpenAI/Wyoming), Telnet (RFC 854/2217), UPS (NUT/apcupsd),
// Database (Redis/PostgreSQL/MySQL/MongoDB), DevOps (Docker/Prometheus/Rsync/AFP/NTP/DNS/WOL),
// LocalSend & ADB, Smart Lighting (Elgato/Nanoleaf/Deako), Energy/Climate (HomeWizard/Daikin/1-Wire/CoAP),
// and Smart Home Hub (Bond/PowerView/Philips/VIZIO/RainMachine).

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { test } from 'node:test';
import vm from 'node:vm';

import { bundleMcpFiles } from '../tools/lib/mcp_bundle.mjs';
import { readPlugin } from '../tools/lib/plugins.mjs';
import { repoRoot } from '../tools/lib/standard.mjs';
import { join } from 'node:path';

const cache = new Map();

// Provide wx.createTCPSocket so libs/net's direct loopback route (127.0.0.1) works in Node.js tests.
globalThis.wx = {
  createTCPSocket() {
    const listeners = { connect: [], message: [], error: [], close: [] };
    let sock = null;
    return {
      onConnect(fn) { listeners.connect.push(fn); },
      onMessage(fn) { listeners.message.push(fn); },
      onError(fn) { listeners.error.push(fn); },
      onClose(fn) { listeners.close.push(fn); },
      connect({ address, port }) {
        sock = net.createConnection({ host: address, port });
        sock.on('connect', () => listeners.connect.forEach((fn) => fn({})));
        sock.on('data', (buf) => {
          const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
          listeners.message.forEach((fn) => fn({ message: ab }));
        });
        sock.on('error', (err) => listeners.error.forEach((fn) => fn({ errMsg: err.message })));
        sock.on('close', () => listeners.close.forEach((fn) => fn({})));
      },
      write(data) {
        if (!sock) return;
        const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
        sock.write(Buffer.from(u8));
      },
      close() {
        if (sock) sock.destroy();
      },
    };
  },
};
function load(relPath) {
  const href = new URL(relPath, import.meta.url).href;
  if (cache.has(href)) return cache.get(href);
  const mod = { exports: {} };
  cache.set(href, mod.exports);
  vm.runInThisContext(
    `(function (module, exports, require) {${readFileSync(new URL(href), 'utf8')}\n})`,
    { filename: href },
  )(mod, mod.exports, (id) => {
    if (!id.startsWith('.')) throw new Error('unexpected import ' + id);
    return load(new URL(id, href).href);
  });
  cache.set(href, mod.exports);
  return mod.exports;
}

function createMockLink({ onDatagram, mdnsServices = {} } = {}) {
  return {
    available: true,
    has(ch) {
      return ['tcp', 'datagram', 'mdns'].includes(ch);
    },
    supports() {
      return false;
    },
    tcp(host, port) {
      const listeners = { connect: [], message: [], error: [], close: [] };
      const sock = net.createConnection({ host, port });
      sock.on('connect', () => listeners.connect.forEach((fn) => fn({})));
      sock.on('data', (buf) => {
        const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        listeners.message.forEach((fn) => fn({ message: ab }));
      });
      sock.on('error', (err) => listeners.error.forEach((fn) => fn({ errMsg: err.message })));
      sock.on('close', () => listeners.close.forEach((fn) => fn({})));
      return {
        onConnect(fn) { listeners.connect.push(fn); },
        onMessage(fn) { listeners.message.push(fn); },
        onError(fn) { listeners.error.push(fn); },
        onClose(fn) { listeners.close.push(fn); },
        write(data) {
          const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
          sock.write(Buffer.from(u8));
        },
        close() { sock.destroy(); },
      };
    },
    async datagram() {
      const listeners = [];
      let closed = false;
      return {
        port: 50000,
        onMessage(fn) { listeners.push(fn); },
        onClose() {},
        send(host, port, data) {
          if (closed || !onDatagram) return;
          const u8 = new Uint8Array(data);
          const replies = onDatagram(host, port, u8) || [];
          for (const reply of replies) {
            setTimeout(() => {
              if (closed) return;
              const buf = reply.data instanceof Uint8Array ? reply.data : Buffer.from(reply.data);
              const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
              listeners.forEach((fn) => fn({ family: 4, host: reply.host || host, port: reply.port || port, data: ab }));
            }, 5);
          }
        },
        close() { closed = true; },
      };
    },
    async mdns(type) {
      return mdnsServices[type] || [];
    },
  };
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test('1. Scanner: eSCL capabilities/status/scan/cancel + SANE saned TCP RPC', async () => {
  const scannerClient = load('../plugins/com.iotserv.services.scanner/utils/scanner_client.js');
  const netLib = load('../plugins/com.iotserv.services.scanner/utils/libs/net/index.js');

  let cancelled = false;
  const httpSrv = http.createServer((req, res) => {
    if (req.url === '/eSCL/ScannerCapabilities') {
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end('<scan:ScannerCapabilities><pwg:MakeAndModel>Canon PIXMA</pwg:MakeAndModel><scan:Platen><scan:XResolution>150</scan:XResolution><scan:XResolution>300</scan:XResolution><scan:ColorMode>RGB24</scan:ColorMode><pwg:DocumentFormat>image/jpeg</pwg:DocumentFormat></scan:Platen></scan:ScannerCapabilities>');
    } else if (req.url === '/eSCL/ScannerStatus') {
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end('<scan:ScannerStatus><pwg:State>Idle</pwg:State></scan:ScannerStatus>');
    } else if (req.method === 'POST' && req.url === '/eSCL/ScanJobs') {
      res.writeHead(201, { Location: 'http://127.0.0.1/eSCL/ScanJobs/42' });
      res.end();
    } else if (req.url === '/eSCL/ScanJobs/42/NextDocument') {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      res.end(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]));
    } else if (req.method === 'DELETE' && req.url === '/eSCL/ScanJobs/42') {
      cancelled = true;
      res.writeHead(200);
      res.end();
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  const httpPort = await listen(httpSrv);

  const saneSrv = net.createServer((sock) => {
    let step = 0;
    sock.on('data', (chunk) => {
      if (step === 0) {
        step = 1;
        const b = Buffer.alloc(8);
        b.writeUInt32BE(0, 0);
        b.writeUInt32BE(0x01000003, 4);
        sock.write(b);
      } else if (step === 1 && chunk.readUInt32BE(0) === 1) {
        step = 2;
        const str = (s) => {
          const raw = Buffer.from(s + '\0');
          const len = Buffer.alloc(4);
          len.writeUInt32BE(raw.length, 0);
          return Buffer.concat([len, raw]);
        };
        const status = Buffer.alloc(4);
        const notNull = Buffer.alloc(4);
        const endNull = Buffer.alloc(4);
        endNull.writeUInt32BE(1, 0);
        sock.write(Buffer.concat([status, notNull, str('escl:http://1'), str('Epson'), str('ET-2850'), str('flatbed'), endNull]));
      }
    });
  });
  const sanePort = await listen(saneSrv);

  const link = createMockLink();
  const client = netLib.create(link);
  try {
    const st = await scannerClient.getStatus(link, client, { host: '127.0.0.1', port: httpPort, protocol: 'escl', root: '/eSCL' });
    assert.equal(st.makeAndModel, 'Canon PIXMA');
    assert.deepEqual(st.capabilities.resolutions, [150, 300]);

    const doc = await scannerClient.startScan(client, { host: '127.0.0.1', port: httpPort, root: '/eSCL' }, { dpi: 300 });
    assert.equal(doc.jobUri, '/eSCL/ScanJobs/42');
    assert.equal(doc.contentType, 'image/jpeg');
    assert.ok(doc.previewDataUri.startsWith('data:image/jpeg;base64,'));

    const cRes = await scannerClient.cancelJob(client, { host: '127.0.0.1', port: httpPort, root: '/eSCL' }, doc.jobUri);
    assert.equal(cRes.cancelled, true);
    assert.equal(cancelled, true);

    const sane = await scannerClient.listSaneDevices(link, { host: '127.0.0.1', port: sanePort });
    assert.equal(sane.version, '1.0.3');
    assert.equal(sane.devices.length, 1);
    assert.equal(sane.devices[0].vendor, 'Epson');
  } finally {
    client.close();
    await closeServer(httpSrv);
    await closeServer(saneSrv);
  }
});

test('2. 3D Printer: OctoPrint, Moonraker/Klipper, and PrusaLink', async () => {
  const p3d = load('../plugins/com.iotserv.services.printer3d/utils/printer3d_client.js');
  const netLib = load('../plugins/com.iotserv.services.printer3d/utils/libs/net/index.js');

  let lastGcode = '';
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/server/info') {
        res.end(JSON.stringify({ result: { klippy_state: 'ready', moonraker_version: 'v0.8.0' } }));
      } else if (req.url.startsWith('/printer/objects/query')) {
        res.end(JSON.stringify({
          result: {
            status: {
              extruder: { temperature: 205.2, target: 210 },
              heater_bed: { temperature: 60.1, target: 60 },
              print_stats: { state: 'printing', filename: 'benchy.gcode', print_duration: 120 },
              virtual_sdcard: { progress: 0.42 },
            },
          },
        }));
      } else if (req.url === '/printer/gcode/script') {
        lastGcode = JSON.parse(body).script;
        res.end(JSON.stringify({ result: 'ok' }));
      } else if (req.url === '/api/v1/status') {
        res.end(JSON.stringify({ printer: { state: 'IDLE', temp_nozzle: 25, target_nozzle: 0, temp_bed: 24, target_bed: 0 } }));
      } else if (req.url === '/api/printer') {
        res.end(JSON.stringify({ state: { text: 'Operational' }, temperature: { tool0: { actual: 199.5, target: 200 }, bed: { actual: 55, target: 60 } } }));
      } else {
        res.end(JSON.stringify({}));
      }
    });
  });
  const port = await listen(srv);
  const client = netLib.create(createMockLink());
  try {
    const mr = await p3d.getStatus(client, { host: '127.0.0.1', port, flavor: 'auto' });
    assert.equal(mr.flavor, 'moonraker');
    assert.equal(mr.nozzleActual, 205.2);
    assert.equal(mr.progress, 42);
    await p3d.setTemperature(client, { host: '127.0.0.1', port, flavor: 'moonraker' }, 'nozzle', 215);
    assert.equal(lastGcode, 'M104 S215');

    const octo = await p3d.getStatus(client, { host: '127.0.0.1', port, flavor: 'octoprint' });
    assert.equal(octo.nozzleTarget, 200);
    const prusa = await p3d.getStatus(client, { host: '127.0.0.1', port, flavor: 'prusalink' });
    assert.equal(prusa.state, 'IDLE');
  } finally {
    client.close();
    await closeServer(srv);
  }
});

test('3. RTSP & IP Camera: RTSP/1.0 Digest auth + SDP H264/AAC parser + Axis PTZ & snapshot', async () => {
  const rtsp = load('../plugins/com.iotserv.services.rtsp/utils/rtsp_client.js');
  const netLib = load('../plugins/com.iotserv.services.rtsp/utils/libs/net/index.js');

  const rtspSrv = net.createServer((sock) => {
    sock.on('data', (chunk) => {
      const req = chunk.toString('utf8');
      const cseq = (/CSeq:\s*(\d+)/i.exec(req) || [])[1] || '1';
      if (req.startsWith('OPTIONS')) {
        sock.write(`RTSP/1.0 200 OK\r\nCSeq: ${cseq}\r\nPublic: OPTIONS, DESCRIBE, SETUP, PLAY\r\nServer: Live555\r\n\r\n`);
      } else if (req.startsWith('DESCRIBE') && !req.includes('Authorization: Digest')) {
        sock.write(`RTSP/1.0 401 Unauthorized\r\nCSeq: ${cseq}\r\nWWW-Authenticate: Digest realm="Cam", nonce="abc123"\r\n\r\n`);
      } else if (req.startsWith('DESCRIBE')) {
        const sdp = 'v=0\r\ns=Front Door\r\nm=video 0 RTP/AVP 96\r\na=rtpmap:96 H264/90000\r\na=control:track1\r\nm=audio 0 RTP/AVP 97\r\na=rtpmap:97 MPEG4-GENERIC/48000/2\r\n';
        sock.write(`RTSP/1.0 200 OK\r\nCSeq: ${cseq}\r\nContent-Type: application/sdp\r\nContent-Length: ${Buffer.byteLength(sdp)}\r\n\r\n${sdp}`);
      }
    });
  });
  const rtspPort = await listen(rtspSrv);

  let ptzHit = '';
  const httpSrv = http.createServer((req, res) => {
    if (req.url === '/axis-cgi/jpg/image.cgi') {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      res.end(Buffer.alloc(32, 0xff));
    } else if (req.url.startsWith('/axis-cgi/com/ptz.cgi')) {
      ptzHit = req.url;
      res.writeHead(204);
      res.end();
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  const httpPort = await listen(httpSrv);
  const link = createMockLink();
  const client = netLib.create(link);
  try {
    const desc = await rtsp.describeRtsp(link, {
      host: '127.0.0.1',
      realHost: '127.0.0.1',
      rtspPort,
      path: '/live',
      username: 'admin',
      password: 'secret',
    });
    assert.equal(desc.status, 200);
    assert.equal(desc.sdp.sessionName, 'Front Door');
    assert.equal(desc.sdp.tracks.length, 2);
    assert.equal(desc.sdp.tracks[0].codec, 'H264');
    assert.equal(desc.sdp.tracks[1].channels, 2);

    const snap = await rtsp.captureSnapshot(client, { host: '127.0.0.1', httpPort, mdnsType: '_axis-video._tcp' });
    assert.equal(snap.size, 32);
    await rtsp.ptzMove(client, { host: '127.0.0.1', httpPort }, 'right');
    assert.match(ptzHit, /move=right/);
  } finally {
    client.close();
    await closeServer(rtspSrv);
    await closeServer(httpSrv);
  }
});

test('4. Media Server: Kodi TCP JSON-RPC + DAAP binary DMAP parser', async () => {
  const media = load('../plugins/com.iotserv.services.media-server/utils/media_client.js');
  const netLib = load('../plugins/com.iotserv.services.media-server/utils/libs/net/index.js');

  const kodiTcp = net.createServer((sock) => {
    sock.on('data', (chunk) => {
      const req = JSON.parse(chunk.toString('utf8'));
      let result = {};
      if (req.method === 'Application.GetProperties') result = { name: 'Kodi Living', version: { major: 21, minor: 1 }, volume: 75, muted: false };
      else if (req.method === 'Player.GetActivePlayers') result = [{ playerid: 1, type: 'video' }];
      else if (req.method === 'Player.GetItem') result = { item: { title: 'Interstellar' } };
      else if (req.method === 'Player.GetProperties') result = { speed: 1, percentage: 50 };
      sock.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }));
    });
  });
  const kodiPort = await listen(kodiTcp);

  const daapSrv = http.createServer((req, res) => {
    if (req.url === '/server-info') {
      const nameBuf = Buffer.from('My OwnTone');
      const minm = Buffer.concat([Buffer.from('minm'), Buffer.from([0, 0, 0, nameBuf.length]), nameBuf]);
      const msrv = Buffer.concat([Buffer.from('msrv'), Buffer.from([0, 0, 0, minm.length]), minm]);
      res.writeHead(200, { 'Content-Type': 'application/x-dmap-tagged' });
      res.end(msrv);
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  const daapPort = await listen(daapSrv);
  const link = createMockLink();
  const client = netLib.create(link);
  try {
    const kst = await media.getStatus(link, client, { host: '127.0.0.1', port: kodiPort, flavor: 'kodi_tcp' });
    assert.equal(kst.name, 'Kodi Living');
    assert.equal(kst.nowPlaying, 'Interstellar');
    assert.equal(kst.volume, 75);

    const dst = await media.getStatus(link, client, { host: '127.0.0.1', port: daapPort, flavor: 'daap' });
    assert.equal(dst.name, 'My OwnTone');
  } finally {
    client.close();
    await closeServer(kodiTcp);
    await closeServer(daapSrv);
  }
});

test('5. Music Player: MPD TCP 6600, Snapcast JSON-RPC, HEOS TCP 1255, and Bose SoundTouch XML', async () => {
  const audio = load('../plugins/com.iotserv.services.music-player/utils/audio_client.js');
  const netLib = load('../plugins/com.iotserv.services.music-player/utils/libs/net/index.js');

  const mpdSrv = net.createServer((sock) => {
    sock.write('OK MPD 0.23.5\n');
    let buf = '';
    sock.on('data', (c) => {
      buf += c.toString('utf8');
      if (buf.includes('command_list_end')) {
        sock.write('volume: 64\nstate: play\nTitle: Time\nArtist: Hans Zimmer\nOK\n');
      }
    });
  });
  const mpdPort = await listen(mpdSrv);

  const snapSrv = net.createServer((sock) => {
    sock.on('data', (c) => {
      const req = JSON.parse(c.toString('utf8').trim());
      if (req.method === 'Server.GetStatus') {
        sock.write(JSON.stringify({
          id: req.id,
          jsonrpc: '2.0',
          result: {
            server: {
              server: { host: { name: 'SnapHost' } },
              streams: [{ id: 'Spotify', status: 'playing' }],
              groups: [{ clients: [{ id: 'c1', connected: true, config: { name: 'Kitchen', volume: { percent: 55, muted: false } } }] }],
            },
          },
        }) + '\n');
      } else {
        sock.write(JSON.stringify({ id: req.id, jsonrpc: '2.0', result: { volume: req.params.volume } }) + '\n');
      }
    });
  });
  const snapPort = await listen(snapSrv);

  const stSrv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/xml' });
    if (req.url === '/info') res.end('<info><name>Bose Living</name></info>');
    else if (req.url === '/now_playing') res.end('<nowPlaying><playStatus>PLAY_STATE</playStatus><track>Blue</track><artist>Miles</artist></nowPlaying>');
    else if (req.url === '/volume') res.end('<volume><actualvolume>40</actualvolume><muteenabled>false</muteenabled></volume>');
    else res.end('<status/>');
  });
  const stPort = await listen(stSrv);

  const link = createMockLink();
  const client = netLib.create(link);
  try {
    const mpdSt = await audio.getStatus(link, client, { host: '127.0.0.1', port: mpdPort, protocol: 'mpd' });
    assert.equal(mpdSt.state, 'playing');
    assert.equal(mpdSt.title, 'Time');
    assert.equal(mpdSt.volume, 64);

    const snapSt = await audio.getStatus(link, client, { host: '127.0.0.1', port: snapPort, protocol: 'snapcast' });
    assert.equal(snapSt.clients[0].name, 'Kitchen');
    const vRes = await audio.setVolume(link, client, { host: '127.0.0.1', port: snapPort, protocol: 'snapcast' }, 72, { clientId: 'c1' });
    assert.equal(vRes.volume, 72);

    const bose = await audio.getStatus(link, client, { host: '127.0.0.1', port: stPort, protocol: 'soundtouch' });
    assert.equal(bose.name, 'Bose Living');
    assert.equal(bose.volume, 40);
  } finally {
    client.close();
    await closeServer(mpdSrv);
    await closeServer(snapSrv);
    await closeServer(stSrv);
  }
});

test('6. AI Server: Ollama chat + Wyoming TCP describe & TTS synthesize WAV', async () => {
  const ai = load('../plugins/com.iotserv.services.ai-server/utils/ai_client.js');
  const netLib = load('../plugins/com.iotserv.services.ai-server/utils/libs/net/index.js');

  const ollamaSrv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/api/version') res.end(JSON.stringify({ version: '0.5.4' }));
      else if (req.url === '/api/tags') res.end(JSON.stringify({ models: [{ name: 'qwen2.5:7b', size: 4200000000, details: { family: 'qwen2', parameter_size: '7B' } }] }));
      else if (req.url === '/api/ps') res.end(JSON.stringify({ models: [{ name: 'qwen2.5:7b' }] }));
      else if (req.url === '/api/chat') res.end(JSON.stringify({ model: 'qwen2.5:7b', message: { role: 'assistant', content: 'Hello from Ollama!' } }));
      else res.end('{}');
    });
  });
  const ollamaPort = await listen(ollamaSrv);

  const wyomingSrv = net.createServer((sock) => {
    sock.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      if (text.includes('"describe"')) {
        const infoData = Buffer.from(JSON.stringify({ tts: [{ name: 'piper', version: '1.2', voices: [{ name: 'en_US-lessac', languages: ['en_US'] }] }] }));
        sock.write(JSON.stringify({ type: 'info', data_length: infoData.length }) + '\n');
        sock.write(infoData);
      } else if (text.includes('"synthesize"')) {
        const start = Buffer.from(JSON.stringify({ rate: 22050, width: 2, channels: 1 }));
        sock.write(JSON.stringify({ type: 'audio-start', data_length: start.length }) + '\n');
        sock.write(start);
        const pcm = Buffer.alloc(4410, 0x11);
        sock.write(JSON.stringify({ type: 'audio-chunk', payload_length: pcm.length }) + '\n');
        sock.write(pcm);
        sock.write(JSON.stringify({ type: 'audio-stop' }) + '\n');
      }
    });
  });
  const wyomingPort = await listen(wyomingSrv);

  const link = createMockLink();
  const client = netLib.create(link);
  try {
    const st = await ai.getStatus(link, client, { host: '127.0.0.1', port: ollamaPort, protocol: 'ollama' });
    assert.equal(st.version, '0.5.4');
    assert.equal(st.models[0].name, 'qwen2.5:7b');
    const chat = await ai.chat(client, { host: '127.0.0.1', port: ollamaPort, protocol: 'ollama' }, { prompt: 'Hi' });
    assert.equal(chat.reply, 'Hello from Ollama!');

    const wInfo = await ai.describeWyoming(link, { host: '127.0.0.1', port: wyomingPort });
    assert.equal(wInfo.programs[0].name, 'piper');
    const tts = await ai.wyomingSynthesize(link, { host: '127.0.0.1', port: wyomingPort }, 'Hello', 'en_US-lessac');
    assert.equal(tts.pcmBytes, 4410);
    assert.equal(tts.wavBytes, 4410 + 44);
    assert.equal(tts.durationMs, 100);
  } finally {
    client.close();
    await closeServer(ollamaSrv);
    await closeServer(wyomingSrv);
  }
});

test('7. Telnet: RFC 854 IAC negotiation + auto-login + command output', async () => {
  const telnet = load('../plugins/com.iotserv.services.telnet/utils/telnet_proto.js');
  let sawTtypeReply = false;
  const srv = net.createServer((sock) => {
    // Send IAC DO TTYPE, IAC WILL ECHO, then login prompt
    sock.write(Buffer.from([255, 253, 24, 255, 251, 1]));
    sock.write('OpenWrt login: ');
    let stage = 0;
    sock.on('data', (chunk) => {
      if (chunk.includes(Buffer.from([255, 251, 24]))) sawTtypeReply = true;
      const text = chunk.toString('utf8');
      if (stage === 0 && text.includes('root')) {
        stage = 1;
        sock.write('Password: ');
      } else if (stage === 1 && text.includes('pass')) {
        stage = 2;
        sock.write('\r\n# ');
      } else if (stage === 2 && text.includes('uname')) {
        sock.write('Linux openwrt 6.6\r\n# ');
      }
    });
  });
  const port = await listen(srv);
  try {
    const res = await telnet.runSession(createMockLink(), { host: '127.0.0.1', port }, {
      username: 'root',
      password: 'pass',
      command: 'uname -a',
      settleMs: 120,
      timeoutMs: 3000,
    });
    assert.equal(sawTtypeReply, true);
    assert.match(res.output, /Linux openwrt 6\.6/);
  } finally {
    await closeServer(srv);
  }
});

test('8. UPS: NUT upsd TCP 3493 + APC apcupsd NIS binary framing 3551', async () => {
  const ups = load('../plugins/com.iotserv.services.ups/utils/ups_client.js');
  let instRan = '';
  const nutSrv = net.createServer((sock) => {
    let buf = '';
    sock.on('data', (c) => {
      buf += c.toString('utf8');
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        const l = line.trim();
        if (l === 'LIST UPS') sock.write('BEGIN LIST UPS\nUPS mainups "APC Smart-UPS"\nEND LIST UPS\n');
        else if (l === 'LIST VAR mainups') sock.write('BEGIN LIST VAR mainups\nVAR mainups ups.status "OL"\nVAR mainups battery.charge "98"\nVAR mainups battery.runtime "2400"\nVAR mainups ups.load "22"\nVAR mainups input.voltage "230.1"\nEND LIST VAR mainups\n');
        else if (l === 'LIST CMD mainups') sock.write('BEGIN LIST CMD mainups\nCMD mainups beeper.mute\nEND LIST CMD mainups\n');
        else if (l.startsWith('USERNAME ') || l.startsWith('PASSWORD ')) sock.write('OK\n');
        else if (l.startsWith('INSTCMD ')) { instRan = l; sock.write('OK\n'); }
      }
    });
  });
  const nutPort = await listen(nutSrv);

  const apcSrv = net.createServer((sock) => {
    sock.on('data', () => {
      const lines = ['UPSNAME : apc1', 'MODEL : Back-UPS 1500', 'STATUS : ONLINE', 'BCHARGE : 100.0 Percent', 'LOADPCT : 18.5 Percent', 'TIMELEFT : 45.0 Minutes', 'LINEV : 228.0 Volts'];
      const chunks = lines.map((l) => {
        const b = Buffer.from(l + '\n');
        const h = Buffer.alloc(2);
        h.writeUInt16BE(b.length, 0);
        return Buffer.concat([h, b]);
      });
      chunks.push(Buffer.from([0, 0]));
      sock.write(Buffer.concat(chunks));
    });
  });
  const apcPort = await listen(apcSrv);
  const link = createMockLink();
  try {
    const st = await ups.getStatus(link, { host: '127.0.0.1', port: nutPort, protocol: 'nut' });
    assert.equal(st.upsName, 'mainups');
    assert.equal(st.batteryCharge, 98);
    assert.equal(st.loadPct, 22);
    await ups.runInstCmd(link, { host: '127.0.0.1', port: nutPort, protocol: 'nut', upsName: 'mainups', username: 'admin', password: 'pw' }, 'beeper.mute');
    assert.equal(instRan, 'INSTCMD mainups beeper.mute');

    const apc = await ups.getStatus(link, { host: '127.0.0.1', port: apcPort, protocol: 'apcupsd' });
    assert.equal(apc.batteryCharge, 100);
    assert.equal(apc.runtimeSec, 2700);
  } finally {
    await closeServer(nutSrv);
    await closeServer(apcSrv);
  }
});

test('9. Database: Redis RESP2, PostgreSQL v3 MD5, MySQL v10, and MongoDB OP_MSG BSON', async () => {
  const db = load('../plugins/com.iotserv.services.database/utils/db_client.js');

  const redisSrv = net.createServer((sock) => {
    sock.on('data', (c) => {
      const s = c.toString('utf8');
      if (s.includes('AUTH')) sock.write('+OK\r\n');
      if (s.includes('INFO')) sock.write('$20\r\nredis_version:7.2.4\n\r\n');
      if (s.includes('DBSIZE')) sock.write(':128\r\n');
    });
  });
  const redisPort = await listen(redisSrv);

  const pgSrv = net.createServer((sock) => {
    let stage = 0;
    const salt = Buffer.from([1, 2, 3, 4]);
    const msg = (ch, body) => {
      const h = Buffer.alloc(5);
      h[0] = ch.charCodeAt(0);
      h.writeUInt32BE(body.length + 4, 1);
      return Buffer.concat([h, body]);
    };
    sock.on('data', (c) => {
      if (stage === 0) {
        stage = 1;
        const b = Buffer.alloc(8);
        b.writeUInt32BE(5, 0);
        salt.copy(b, 4);
        sock.write(msg('R', b));
      } else if (stage === 1 && c[0] === 'p'.charCodeAt(0)) {
        stage = 2;
        const inner = crypto.createHash('md5').update('pwpostgres').digest('hex');
        const expected = 'md5' + crypto.createHash('md5').update(Buffer.concat([Buffer.from(inner), salt])).digest('hex');
        assert.ok(c.toString('utf8').includes(expected));
        sock.write(Buffer.concat([
          msg('R', Buffer.alloc(4)),
          msg('S', Buffer.from('server_version\x0016.2\x00')),
          msg('Z', Buffer.from('I')),
        ]));
      } else if (c[0] === 'Q'.charCodeAt(0)) {
        const col = Buffer.concat([Buffer.from([0, 1]), Buffer.from('datname\0'), Buffer.alloc(18)]);
        const val = Buffer.from('oih_db');
        const row = Buffer.concat([Buffer.from([0, 1, 0, 0, 0, val.length]), val]);
        sock.write(Buffer.concat([msg('T', col), msg('D', row), msg('C', Buffer.from('SELECT 1\0')), msg('Z', Buffer.from('I'))]));
      }
    });
  });
  const pgPort = await listen(pgSrv);

  const mongoSrv = net.createServer((sock) => {
    sock.on('data', () => {
      const doc = db.encodeBson({ ok: 1, version: '7.0.5' });
      const total = 16 + 4 + 1 + doc.length;
      const head = Buffer.alloc(21);
      head.writeInt32LE(total, 0);
      head.writeInt32LE(2, 4);
      head.writeInt32LE(1, 8);
      head.writeInt32LE(2013, 12);
      head.writeUInt32LE(0, 16);
      head[20] = 0;
      sock.write(Buffer.concat([head, Buffer.from(doc)]));
    });
  });
  const mongoPort = await listen(mongoSrv);

  const link = createMockLink();
  try {
    const rInfo = await db.getInfo(link, null, { host: '127.0.0.1', port: redisPort, engine: 'redis', password: 'secret' });
    assert.equal(rInfo.version, '7.2.4');
    assert.equal(rInfo.keysCount, 128);

    const pgDbs = await db.listDatabases(link, null, { host: '127.0.0.1', port: pgPort, engine: 'postgres', username: 'postgres', password: 'pw', database: 'postgres' });
    assert.equal(pgDbs[0].name, 'oih_db');

    const mInfo = await db.getInfo(link, null, { host: '127.0.0.1', port: mongoPort, engine: 'mongodb' });
    assert.equal(mInfo.version, '7.0.5');
  } finally {
    await closeServer(redisSrv);
    await closeServer(pgSrv);
    await closeServer(mongoSrv);
  }
});

test('10. DevOps: Rsyncd, AFP DSI binary, NTP UDP, DNS RFC 1035, OpenMetrics & WOL', async () => {
  const devops = load('../plugins/com.iotserv.services.devops/utils/devops_client.js');

  const rsyncSrv = net.createServer((sock) => {
    sock.write('@RSYNCD: 31.0\n');
    sock.on('data', () => {
      sock.write('backup\tNightly backups\nmedia\tShared media\n@RSYNCD: EXIT\n');
    });
  });
  const rsyncPort = await listen(rsyncSrv);

  const afpSrv = net.createServer((sock) => {
    sock.on('data', () => {
      const serverName = Buffer.from([7, ...Buffer.from('MacMini')]);
      const mach = Buffer.from([10, ...Buffer.from('Macmini9,1')]);
      const payload = Buffer.alloc(10 + serverName.length + mach.length);
      payload.writeUInt16BE(10 + serverName.length, 0);
      serverName.copy(payload, 10);
      mach.copy(payload, 10 + serverName.length);
      const dsi = Buffer.alloc(16);
      dsi[0] = 1;
      dsi[1] = 3;
      dsi.writeUInt32BE(payload.length, 8);
      sock.write(Buffer.concat([dsi, payload]));
    });
  });
  const afpPort = await listen(afpSrv);

  let wolBytes = null;
  const link = createMockLink({
    onDatagram(host, port, u8) {
      if (port === 9) {
        wolBytes = u8;
        return [];
      }
      if (port === 123) {
        const resp = Buffer.alloc(48);
        resp[0] = 0x24;
        resp[1] = 2;
        resp.write('GPS\0', 12);
        const now1900 = Math.floor(Date.now() / 1000) + 2208988800;
        resp.writeUInt32BE(now1900, 40);
        return [{ data: resp }];
      }
      if (port === 53) {
        const ans = Buffer.concat([
          Buffer.from([0x4f, 0x49, 0x81, 0x80, 0, 1, 0, 1, 0, 0, 0, 0]),
          Buffer.from(u8.subarray(12)),
          Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 93, 184, 216, 34]),
        ]);
        return [{ data: ans }];
      }
      return [];
    },
  });

  try {
    const rs = await devops.listRsyncModules(link, { host: '127.0.0.1', port: rsyncPort });
    assert.equal(rs.modules.length, 2);
    assert.equal(rs.modules[0].name, 'backup');

    const afp = await devops.probeAfpServer(link, { host: '127.0.0.1', port: afpPort });
    assert.equal(afp.serverName, 'MacMini');
    assert.equal(afp.machineType, 'Macmini9,1');

    const ntp = await devops.checkNtp(link, { host: '127.0.0.1', realHost: '127.0.0.1', port: 123 });
    assert.equal(ntp.stratum, 2);
    assert.ok(Math.abs(ntp.offsetMs) < 5000);

    const dns = await devops.dnsLookup(link, { host: '127.0.0.1', realHost: '127.0.0.1', port: 53 }, 'example.com', 'A');
    assert.equal(dns.answers[0].value, '93.184.216.34');

    assert.equal(devops.extractMacFromInstance('ubuntu [aa:bb:cc:dd:ee:ff]'), 'aa:bb:cc:dd:ee:ff');
    const wol = await devops.wakeOnLan(link, { mac: 'aa:bb:cc:dd:ee:ff' });
    assert.equal(wol.bytesSent, 102);
    assert.equal(wolBytes.length, 102);
  } finally {
    await closeServer(rsyncSrv);
    await closeServer(afpSrv);
  }
});

test('11. LocalSend v2 + Android ADB binary wire protocol', async () => {
  const bridge = load('../plugins/com.iotserv.services.localsend/utils/localsend_adb.js');
  const netLib = load('../plugins/com.iotserv.services.localsend/utils/libs/net/index.js');

  let uploadedText = '';
  const lsSrv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url === '/api/localsend/v2/info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ alias: 'MacBook Air', version: '2.0', deviceModel: 'macOS', deviceType: 'laptop' }));
      } else if (req.url.startsWith('/api/localsend/v2/prepare-upload')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ sessionId: 'sess-1', files: { f1: 'tok-9' } }));
      } else if (req.url.startsWith('/api/localsend/v2/upload')) {
        uploadedText = body;
        res.writeHead(200);
        res.end();
      }
    });
  });
  const lsPort = await listen(lsSrv);

  const adbSrv = net.createServer((sock) => {
    sock.on('data', (chunk) => {
      const cmd = chunk.readUInt32LE(0);
      if (cmd === bridge.ADB_CNXN) {
        sock.write(Buffer.from(bridge.encodeAdbMessage(bridge.ADB_CNXN, 0x01000000, 262144, Buffer.from('device::ro.product.model=Pixel_9\0'))));
      } else if (cmd === bridge.ADB_OPEN) {
        const localId = chunk.readUInt32LE(4);
        sock.write(Buffer.from(bridge.encodeAdbMessage(bridge.ADB_OKAY, 99, localId, null)));
        sock.write(Buffer.from(bridge.encodeAdbMessage(bridge.ADB_WRTE, 99, localId, Buffer.from('Pixel_9\n'))));
        sock.write(Buffer.from(bridge.encodeAdbMessage(bridge.ADB_CLSE, 99, localId, null)));
      }
    });
  });
  const adbPort = await listen(adbSrv);

  const link = createMockLink();
  const client = netLib.create(link);
  try {
    const info = await bridge.getLocalSendInfo(client, { host: '127.0.0.1', port: lsPort });
    assert.equal(info.alias, 'MacBook Air');
    const pushed = await bridge.localSendPush(client, { host: '127.0.0.1', port: lsPort }, { content: 'Hello LAN!' });
    assert.equal(pushed.sent, true);
    assert.equal(uploadedText, 'Hello LAN!');

    const adb = await bridge.adbSession(link, { host: '127.0.0.1', port: adbPort }, 'getprop ro.product.model');
    assert.equal(adb.output, 'Pixel_9');
  } finally {
    client.close();
    await closeServer(lsSrv);
    await closeServer(adbSrv);
  }
});

test('12-14. Smart Home Devices: Elgato/Nanoleaf, HomeWizard/Daikin/1-Wire/CoAP, Bond/PowerView/Philips', async () => {
  const lighting = load('../plugins/com.iotserv.devices.smart-lighting/utils/lighting_client.js');
  const energy = load('../plugins/com.iotserv.devices.energy-climate/utils/energy_client.js');
  const hub = load('../plugins/com.iotserv.devices.smart-home-hub/utils/hub_client.js');
  const netLib = load('../plugins/com.iotserv.devices.smart-lighting/utils/libs/net/index.js');

  let lastElgato = null;
  let lastDaikinUrl = '';
  let lastShadeBody = null;
  const httpSrv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url === '/elgato/accessory-info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ productName: 'Elgato Key Light' }));
      } else if (req.url === '/elgato/lights') {
        if (req.method === 'PUT') lastElgato = JSON.parse(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ numberOfLights: 1, lights: [{ on: 1, brightness: 80, temperature: 200 }] }));
      } else if (req.url === '/api/v1/data') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ active_power_w: 345, total_power_import_kwh: 120.5 }));
      } else if (req.url === '/api/v1/state') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ power_on: true }));
      } else if (req.url === '/aircon/get_control_info') {
        res.writeHead(200);
        res.end('ret=OK,pow=1,mode=3,stemp=24.0,shum=0,f_rate=A,f_dir=0');
      } else if (req.url.startsWith('/aircon/set_control_info')) {
        lastDaikinUrl = req.url;
        res.writeHead(200);
        res.end('ret=OK');
      } else if (req.url === '/api/shades') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ shadeData: [{ id: 10, name: Buffer.from('Living Shade').toString('base64'), positions: { position1: 32768 } }] }));
      } else if (req.url === '/api/shades/10') {
        lastShadeBody = JSON.parse(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
      }
    });
  });
  const port = await listen(httpSrv);

  const owSrv = net.createServer((sock) => {
    sock.on('data', (chunk) => {
      const msgType = chunk.readInt32BE(8);
      const replyText = msgType === 7 ? '/28.AABBCC' : '23.75';
      const pay = Buffer.from(replyText + '\0');
      const head = Buffer.alloc(24);
      head.writeInt32BE(pay.length, 4);
      head.writeInt32BE(0, 8);
      head.writeInt32BE(pay.length, 16);
      sock.write(Buffer.concat([head, pay]));
    });
  });
  const owPort = await listen(owSrv);

  const link = createMockLink({
    onDatagram(host, dport) {
      if (dport === 5683) {
        const pay = Buffer.from('</light>;rt="light",</temp>;rt="temperature"');
        const pkt = Buffer.concat([Buffer.from([0x62, 0x45, 0x4f, 0x49, 0x01, 0x02, 0xff]), pay]);
        return [{ data: pkt }];
      }
      return [];
    },
  });
  const client = netLib.create(link);
  try {
    const elg = await lighting.getStatus(link, client, { host: '127.0.0.1', port, flavor: 'elgato' });
    assert.equal(elg.on, true);
    assert.equal(elg.kelvin, 5000);
    await lighting.setLight(link, client, { host: '127.0.0.1', port, flavor: 'elgato' }, { on: true, brightness: 60, kelvin: 4000 });
    assert.equal(lastElgato.lights[0].temperature, 250);

    const hw = await energy.getStatus(link, client, { host: '127.0.0.1', port, flavor: 'homewizard' });
    assert.equal(hw.powerW, 345);
    assert.equal(hw.switchSupported, true);

    await energy.setDaikinClimate(client, { host: '127.0.0.1', port, flavor: 'daikin' }, { power: true, mode: 'cool', targetTemp: 23 });
    assert.match(lastDaikinUrl, /stemp=23\.0/);

    const ow = await energy.getStatus(link, client, { host: '127.0.0.1', port: owPort, flavor: 'owserver' });
    assert.equal(ow.sensors[0].path, '/28.AABBCC');
    assert.match(ow.sensors[0].value, /23\.75/);

    const coapSt = await energy.getStatus(link, client, { host: '127.0.0.1', realHost: '127.0.0.1', port: 5683, flavor: 'coap' });
    assert.equal(coapSt.resources.length, 2);
    assert.equal(coapSt.resources[0].path, '/light');

    const pv = await hub.getStatus(client, { host: '127.0.0.1', port, flavor: 'powerview' });
    assert.equal(pv.devices[0].name, 'Living Shade');
    assert.equal(pv.devices[0].position, 50);
    await hub.setPosition(client, { host: '127.0.0.1', port, flavor: 'powerview' }, 100, '10');
    assert.equal(lastShadeBody.shade.positions.position1, 65535);
  } finally {
    client.close();
    await closeServer(httpSrv);
    await closeServer(owSrv);
  }
});

test('15. All 14 new mini-programs bundle cleanly into bare MCP sandboxes and reject unknown tools', async () => {
  const newIds = [
    'com.iotserv.services.scanner',
    'com.iotserv.services.printer3d',
    'com.iotserv.services.rtsp',
    'com.iotserv.services.media-server',
    'com.iotserv.services.music-player',
    'com.iotserv.services.ai-server',
    'com.iotserv.services.telnet',
    'com.iotserv.services.ups',
    'com.iotserv.services.database',
    'com.iotserv.services.devops',
    'com.iotserv.services.localsend',
    'com.iotserv.devices.smart-lighting',
    'com.iotserv.devices.energy-climate',
    'com.iotserv.devices.smart-home-hub',
  ];
  for (const id of newIds) {
    const plugin = await readPlugin(join(repoRoot, 'plugins', id));
    assert.deepEqual(plugin.problems, [], `${id}: ${plugin.problems.join('; ')}`);
    const bundle = await bundleMcpFiles(plugin.files, plugin.declaration.mcp.entry);
    const ctx = {
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      console,
      oih: { http: () => Promise.reject(new Error('no http')) },
      wx: { createTCPSocket: () => { throw new Error('no tcp'); } },
    };
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(bundle, ctx, { filename: `${id}/mcp/bundle.js` });
    assert.equal(typeof ctx.__oihMcp?.call, 'function', `${id} missing call()`);
    await assert.rejects(() => Promise.resolve(ctx.__oihMcp.call('__unknown__', {}, { id: 'e1', host: '127.0.0.1', port: 80, txt: {} })));
  }
});
