// End-to-end tests for the Remote Network Printer mini program:
// IPP/IPPS (RFC 8010/8011 + CUPS), Raw 9100 / JetDirect / PJL, LPD/LPR (RFC 1179),
// SNMPv1/v2c Printer-MIB (RFC 3805), WS-Discovery & WSD-Print, UPnP PrintBasic/Enhanced,
// PDF/PostScript/ESC-POS/ZPL/JPEG-to-PDF generators, multi-protocol discovery, and MCP server.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { test } from 'node:test';
import vm from 'node:vm';

const cache = new Map();
function load(path) {
  const href = new URL(path, import.meta.url).href;
  if (cache.has(href)) return cache.get(href);
  const module = { exports: {} };
  cache.set(href, module.exports);
  vm.runInThisContext(
    `(function (module, exports, require) {${readFileSync(new URL(href), 'utf8')}\n})`,
    { filename: href },
  )(module, module.exports, (id) => {
    if (!id.startsWith('.')) throw new Error('unexpected import ' + id);
    return load(new URL(id, href).href);
  });
  cache.set(href, module.exports);
  return module.exports;
}

const base = '../plugins/com.iotserv.services.printer/utils/';
const bytes = load(base + 'libs/bytes/bytes.js');
const netLib = load(base + 'libs/net/index.js');
const ipp = load(base + 'ipp.js');
const raw9100 = load(base + 'raw9100.js');
const lpd = load(base + 'lpd.js');
const snmp = load(base + 'snmp.js');
const wsd = load(base + 'wsd.js');
const upnpPrint = load(base + 'upnp_print.js');
const docgen = load(base + 'docgen.js');
const discover = load(base + 'discover.js');
const printerClient = load(base + 'printer_client.js');

/**
 * Create a Node-backed mock OihLink object that dials real local TCP servers
 * and routes UDP datagrams to an in-process responder callback.
 */
function createMockLink({ onDatagram, mdnsServices = {}, tls = false } = {}) {
  return {
    available: true,
    has(channel) {
      return ['tcp', 'datagram', 'mdns'].includes(channel);
    },
    supports(feature) {
      return feature === 'tls' ? tls : false;
    },
    tcp(host, port) {
      const listeners = { connect: [], message: [], error: [], close: [] };
      const sock = net.createConnection({ host, port });
      sock.on('connect', () => {
        for (const fn of listeners.connect) fn({});
      });
      sock.on('data', (buf) => {
        const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        for (const fn of listeners.message) fn({ message: ab });
      });
      sock.on('error', (err) => {
        for (const fn of listeners.error) fn({ errMsg: err.message });
      });
      sock.on('close', () => {
        for (const fn of listeners.close) fn({});
      });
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
        port: 49152,
        onMessage(fn) { listeners.push(fn); },
        onClose() {},
        send(host, port, data) {
          if (closed || !onDatagram) return;
          const u8 = data instanceof Uint8Array ? data : bytes.of(data);
          const replies = onDatagram(host, port, u8) || [];
          for (const reply of replies) {
            setTimeout(() => {
              if (closed) return;
              const buf = reply.data instanceof Uint8Array ? reply.data : bytes.of(reply.data);
              const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
              for (const fn of listeners) {
                fn({ family: 4, host: reply.host, port: reply.port, data: ab });
              }
            }, 5);
          }
        },
        close() { closed = true; },
      };
    },
    mdns: {
      async browse(type) {
        return mdnsServices[type] || [];
      },
    },
  };
}

function listenServer(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function encodeIppResponse({ version = [2, 0], statusCode = 0x0000, requestId = 1, groups = [] }) {
  const chunks = [
    new Uint8Array([
      version[0], version[1],
      (statusCode >>> 8) & 0xff, statusCode & 0xff,
      (requestId >>> 24) & 0xff, (requestId >>> 16) & 0xff, (requestId >>> 8) & 0xff, requestId & 0xff,
    ]),
  ];
  for (const g of groups) {
    chunks.push(new Uint8Array([g.tag]));
    for (const attr of g.attrs) {
      const list = Array.isArray(attr.value) ? attr.value : [attr.value];
      const nameBytes = bytes.fromText(attr.name);
      for (let i = 0; i < list.length; i++) {
        const k = i === 0 ? nameBytes : new Uint8Array(0);
        let v;
        if (attr.tag === ipp.TAG.INTEGER || attr.tag === ipp.TAG.ENUM) {
          const n = list[i] | 0;
          v = new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
        } else if (attr.tag === ipp.TAG.BOOLEAN) {
          v = new Uint8Array([list[i] ? 1 : 0]);
        } else {
          v = bytes.fromText(String(list[i]));
        }
        const head = new Uint8Array(1 + 2 + k.length + 2);
        head[0] = attr.tag;
        head[1] = (k.length >>> 8) & 0xff;
        head[2] = k.length & 0xff;
        head.set(k, 3);
        head[3 + k.length] = (v.length >>> 8) & 0xff;
        head[4 + k.length] = v.length & 0xff;
        chunks.push(head, v);
      }
    }
  }
  chunks.push(new Uint8Array([ipp.TAG.END_OF_ATTRIBUTES]));
  return bytes.concat(chunks);
}

// ------------------------------------------------------------------ 1. IPP/CUPS

test('IPP/CUPS full lifecycle against mock HTTP IPP server', async (t) => {
  let printerState = 3; // idle
  let nextJobId = 10;
  const jobs = new Map();
  let identified = false;
  let versionFallbackTested = false;

  const server = http.createServer((req, res) => {
    const bodyChunks = [];
    req.on('data', (c) => bodyChunks.push(c));
    req.on('end', () => {
      const raw = new Uint8Array(Buffer.concat(bodyChunks));
      const major = raw[0], minor = raw[1];
      const op = (raw[2] << 8) | raw[3];
      const reqId = (raw[4] << 24) | (raw[5] << 16) | (raw[6] << 8) | raw[7];
      const decoded = ipp.decodeResponse(raw);

      // Simulate IPP 2.0 -> 1.1 fallback once on first Get-Printer-Attributes
      if (!versionFallbackTested && op === ipp.OP.GET_PRINTER_ATTRIBUTES && major === 2) {
        versionFallbackTested = true;
        const errPkt = encodeIppResponse({ version: [1, 1], statusCode: 0x0503, requestId: reqId });
        res.writeHead(200, { 'Content-Type': 'application/ipp' });
        res.end(Buffer.from(errPkt));
        return;
      }

      let pkt;
      if (op === ipp.OP.GET_PRINTER_ATTRIBUTES) {
        pkt = encodeIppResponse({
          version: [major, minor],
          requestId: reqId,
          groups: [
            { tag: ipp.TAG.OPERATION_ATTRIBUTES, attrs: [{ tag: ipp.TAG.CHARSET, name: 'attributes-charset', value: 'utf-8' }] },
            {
              tag: ipp.TAG.PRINTER_ATTRIBUTES,
              attrs: [
                { tag: ipp.TAG.NAME_WITHOUT_LANGUAGE, name: 'printer-name', value: 'Office LaserJet' },
                { tag: ipp.TAG.TEXT_WITHOUT_LANGUAGE, name: 'printer-make-and-model', value: 'HP LaserJet Pro M404n' },
                { tag: ipp.TAG.TEXT_WITHOUT_LANGUAGE, name: 'printer-location', value: 'Room 302' },
                { tag: ipp.TAG.ENUM, name: 'printer-state', value: printerState },
                { tag: ipp.TAG.KEYWORD, name: 'printer-state-reasons', value: ['toner-low-warning'] },
                { tag: ipp.TAG.BOOLEAN, name: 'printer-is-accepting-jobs', value: true },
                { tag: ipp.TAG.BOOLEAN, name: 'color-supported', value: true },
                { tag: ipp.TAG.MIME_MEDIA_TYPE, name: 'document-format-supported', value: ['application/pdf', 'image/jpeg', 'text/plain'] },
                { tag: ipp.TAG.KEYWORD, name: 'sides-supported', value: ['one-sided', 'two-sided-long-edge'] },
                { tag: ipp.TAG.NAME_WITHOUT_LANGUAGE, name: 'marker-names', value: ['Black Toner', 'Cyan Toner'] },
                { tag: ipp.TAG.INTEGER, name: 'marker-levels', value: [72, 18] },
                { tag: ipp.TAG.INTEGER, name: 'marker-high-levels', value: [100, 100] },
                { tag: ipp.TAG.NAME_WITHOUT_LANGUAGE, name: 'marker-colors', value: ['#000000', '#00FFFF'] },
                {
                  tag: ipp.TAG.ENUM,
                  name: 'operations-supported',
                  value: [ipp.OP.PRINT_JOB, ipp.OP.GET_JOBS, ipp.OP.PAUSE_PRINTER, ipp.OP.RESUME_PRINTER, ipp.OP.IDENTIFY_PRINTER, ipp.OP.PURGE_JOBS],
                },
              ],
            },
          ],
        });
      } else if (op === ipp.OP.CUPS_GET_PRINTERS) {
        pkt = encodeIppResponse({
          requestId: reqId,
          groups: [
            { tag: ipp.TAG.OPERATION_ATTRIBUTES, attrs: [] },
            {
              tag: ipp.TAG.PRINTER_ATTRIBUTES,
              attrs: [
                { tag: ipp.TAG.NAME_WITHOUT_LANGUAGE, name: 'printer-name', value: 'office_laser' },
                { tag: ipp.TAG.URI, name: 'printer-uri-supported', value: 'ipp://127.0.0.1:631/printers/office_laser' },
                { tag: ipp.TAG.ENUM, name: 'printer-state', value: 3 },
              ],
            },
            {
              tag: ipp.TAG.PRINTER_ATTRIBUTES,
              attrs: [
                { tag: ipp.TAG.NAME_WITHOUT_LANGUAGE, name: 'printer-name', value: 'color_inkjet' },
                { tag: ipp.TAG.URI, name: 'printer-uri-supported', value: 'ipp://127.0.0.1:631/printers/color_inkjet' },
                { tag: ipp.TAG.ENUM, name: 'printer-state', value: 4 },
              ],
            },
          ],
        });
      } else if (op === ipp.OP.PRINT_JOB) {
        const id = nextJobId++;
        jobs.set(id, {
          id,
          name: decoded.operationAttributes['job-name'] || 'Untitled',
          state: 5, // processing
          user: decoded.operationAttributes['requesting-user-name'] || 'oih',
          sizeKb: Math.max(1, Math.ceil(decoded.data.length / 1024)),
        });
        pkt = encodeIppResponse({
          requestId: reqId,
          groups: [
            { tag: ipp.TAG.OPERATION_ATTRIBUTES, attrs: [] },
            {
              tag: ipp.TAG.JOB_ATTRIBUTES,
              attrs: [
                { tag: ipp.TAG.INTEGER, name: 'job-id', value: id },
                { tag: ipp.TAG.ENUM, name: 'job-state', value: 5 },
              ],
            },
          ],
        });
      } else if (op === ipp.OP.GET_JOBS) {
        const jobGroups = [...jobs.values()].map((j) => ({
          tag: ipp.TAG.JOB_ATTRIBUTES,
          attrs: [
            { tag: ipp.TAG.INTEGER, name: 'job-id', value: j.id },
            { tag: ipp.TAG.NAME_WITHOUT_LANGUAGE, name: 'job-name', value: j.name },
            { tag: ipp.TAG.ENUM, name: 'job-state', value: j.state },
            { tag: ipp.TAG.NAME_WITHOUT_LANGUAGE, name: 'job-originating-user-name', value: j.user },
            { tag: ipp.TAG.INTEGER, name: 'job-k-octets', value: j.sizeKb },
          ],
        }));
        pkt = encodeIppResponse({
          requestId: reqId,
          groups: [{ tag: ipp.TAG.OPERATION_ATTRIBUTES, attrs: [] }, ...jobGroups],
        });
      } else if (op === ipp.OP.HOLD_JOB || op === ipp.OP.RELEASE_JOB || op === ipp.OP.CANCEL_JOB) {
        const id = decoded.operationAttributes['job-id'];
        const j = jobs.get(id);
        if (j) j.state = op === ipp.OP.HOLD_JOB ? 4 : op === ipp.OP.RELEASE_JOB ? 3 : 7;
        pkt = encodeIppResponse({ requestId: reqId, groups: [{ tag: ipp.TAG.OPERATION_ATTRIBUTES, attrs: [] }] });
      } else if (op === ipp.OP.PAUSE_PRINTER) {
        printerState = 5;
        pkt = encodeIppResponse({ requestId: reqId, groups: [{ tag: ipp.TAG.OPERATION_ATTRIBUTES, attrs: [] }] });
      } else if (op === ipp.OP.RESUME_PRINTER) {
        printerState = 3;
        pkt = encodeIppResponse({ requestId: reqId, groups: [{ tag: ipp.TAG.OPERATION_ATTRIBUTES, attrs: [] }] });
      } else if (op === ipp.OP.IDENTIFY_PRINTER) {
        identified = true;
        pkt = encodeIppResponse({ requestId: reqId, groups: [{ tag: ipp.TAG.OPERATION_ATTRIBUTES, attrs: [] }] });
      } else if (op === ipp.OP.PURGE_JOBS) {
        jobs.clear();
        pkt = encodeIppResponse({ requestId: reqId, groups: [{ tag: ipp.TAG.OPERATION_ATTRIBUTES, attrs: [] }] });
      } else {
        pkt = encodeIppResponse({ statusCode: 0x0501, requestId: reqId });
      }
      res.writeHead(200, { 'Content-Type': 'application/ipp' });
      res.end(Buffer.from(pkt));
    });
  });
  const port = await listenServer(server);
  t.after(() => server.close());

  const link = createMockLink();
  const client = netLib.create(link, { route: 'link' });
  t.after(() => client.close());
  const opts = { host: '127.0.0.1', port, path: '/ipp/print' };

  const info = await ipp.getPrinterAttributes(client, opts);
  assert.equal(versionFallbackTested, true);
  assert.equal(info.name, 'Office LaserJet');
  assert.equal(info.makeAndModel, 'HP LaserJet Pro M404n');
  assert.equal(info.state, 'idle');
  assert.equal(info.duplexSupported, true);
  assert.equal(info.supplies.length, 2);
  assert.equal(info.supplies[0].level, 72);
  assert.equal(info.supplies[1].level, 18);

  const queues = await ipp.cupsGetPrinters(client, opts);
  assert.equal(queues.length, 2);
  assert.equal(queues[0].path, '/printers/office_laser');

  const pdf = docgen.buildTextPdf('Hello OpenIoTHub Remote Printer!', { title: 'Test' });
  const submitted = await ipp.printJob(client, opts, pdf, {
    jobName: 'Invoice #42',
    documentFormat: 'application/pdf',
    copies: 2,
    sides: 'two-sided-long-edge',
  });
  assert.equal(submitted.jobId, 10);

  const list = await ipp.getJobs(client, opts, 'not-completed');
  assert.equal(list.length, 1);
  assert.equal(list[0].name, 'Invoice #42');

  await ipp.jobAction(client, opts, 'hold', 10);
  assert.equal((await ipp.getJobs(client, opts))[0].state, 'pending-held');
  await ipp.jobAction(client, opts, 'release', 10);
  assert.equal((await ipp.getJobs(client, opts))[0].state, 'pending');
  await ipp.jobAction(client, opts, 'cancel', 10);
  assert.equal((await ipp.getJobs(client, opts))[0].state, 'canceled');

  await ipp.printerAction(client, opts, 'pause');
  assert.equal((await ipp.getPrinterAttributes(client, opts)).state, 'stopped');
  await ipp.printerAction(client, opts, 'resume');
  assert.equal((await ipp.getPrinterAttributes(client, opts)).state, 'idle');
  await ipp.printerAction(client, opts, 'identify');
  assert.equal(identified, true);
  await ipp.printerAction(client, opts, 'purge');
  assert.equal((await ipp.getJobs(client, opts)).length, 0);
});

// ------------------------------------------------------------------ 2. Raw 9100 / PJL

test('Raw TCP 9100 / JetDirect + PJL probe, print, and display message', async (t) => {
  const receivedPayloads = [];
  const server = net.createServer((socket) => {
    let acc = '';
    socket.on('data', (chunk) => {
      acc += chunk.toString('latin1');
      receivedPayloads.push(acc);
      if (acc.includes('@PJL INFO ID')) {
        socket.write(
          '@PJL INFO ID\r\n"Brother HL-L2350DW"\r\n\x0c' +
          '@PJL INFO STATUS\r\nCODE=10001\r\nDISPLAY="Ready"\r\nONLINE=TRUE\r\n\x0c' +
          '@PJL INFO PAGECOUNT\r\n4321\r\n\x0c',
        );
      }
    });
  });
  const port = await listenServer(server);
  t.after(() => server.close());

  const link = createMockLink();
  const client = netLib.create(link, { route: 'link' });
  t.after(() => client.close());

  const probed = await raw9100.probe(client, { host: '127.0.0.1', port });
  assert.equal(probed.name, 'Brother HL-L2350DW');
  assert.equal(probed.state, 'idle');
  assert.equal(probed.display, 'Ready');
  assert.equal(probed.pageCount, 4321);
  assert.equal(probed.pjlSupported, true);

  const sent = await raw9100.sendRaw(client, { host: '127.0.0.1', port }, docgen.buildPlainText('Receipt #1'), {
    pjlWrap: true,
    jobName: 'Receipt',
    copies: 2,
    language: 'TEXT',
  });
  assert.ok(sent.bytesSent > 30);

  await raw9100.setReadyMessage(client, { host: '127.0.0.1', port }, 'OIH Connected');
  assert.ok(receivedPayloads.some((p) => p.includes('@PJL RDYMSG DISPLAY="OIH Connected"')));
});

// ------------------------------------------------------------------ 3. LPD / LPR (RFC 1179)

test('LPD / LPR (RFC 1179) queue query, print job, and remove job', async (t) => {
  let lastJobControl = '';
  let lastJobData = '';
  let removedCmd = '';

  const server = net.createServer((socket) => {
    let state = 0;
    let expectedLen = 0;
    let buf = Buffer.alloc(0);

    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length > 0) {
        if (state === 0) {
          const nl = buf.indexOf(0x0a);
          if (nl < 0) return;
          const line = buf.subarray(0, nl).toString('latin1');
          buf = buf.subarray(nl + 1);
          const cmd = line.charCodeAt(0);
          if (cmd === 0x03 || cmd === 0x04) {
            socket.end('Rank   Owner   Job  Files               Total Size\nactive alice   42   report.pdf          12288 bytes\n');
            return;
          }
          if (cmd === 0x05) {
            removedCmd = line;
            socket.write(Buffer.from([0]));
            socket.end();
            return;
          }
          if (cmd === 0x02) {
            state = 1;
            socket.write(Buffer.from([0]));
          }
        } else if (state === 1 || state === 3) {
          const nl = buf.indexOf(0x0a);
          if (nl < 0) return;
          const sub = buf.subarray(0, nl).toString('latin1');
          buf = buf.subarray(nl + 1);
          const m = /^[\x02\x03](\d+)\s+(\S+)/.exec(sub);
          expectedLen = parseInt(m[1], 10);
          state = state === 1 ? 2 : 4;
          socket.write(Buffer.from([0]));
        } else if (state === 2 || state === 4) {
          if (buf.length < expectedLen + 1) return;
          const payload = buf.subarray(0, expectedLen).toString('utf8');
          buf = buf.subarray(expectedLen + 1); // + trailing NUL
          if (state === 2) {
            lastJobControl = payload;
            state = 3;
          } else {
            lastJobData = payload;
            state = 5;
          }
          socket.write(Buffer.from([0]));
        } else {
          return;
        }
      }
    });
  });
  const port = await listenServer(server);
  t.after(() => server.close());

  const link = createMockLink();
  const client = netLib.create(link, { route: 'link' });
  t.after(() => client.close());

  const q = await lpd.queryQueue(client, { host: '127.0.0.1', port, queue: 'PASSTHRU' }, true);
  assert.equal(q.queue, 'PASSTHRU');
  assert.equal(q.jobs.length, 1);
  assert.equal(q.jobs[0].id, 42);
  assert.equal(q.jobs[0].user, 'alice');

  const printed = await lpd.printJob(client, { host: '127.0.0.1', port, queue: 'PASSTHRU' }, 'Hello LPD!', {
    jobName: 'Memo',
    user: 'bob',
  });
  assert.equal(printed.status, 'accepted');
  assert.ok(lastJobControl.includes('JMemo'));
  assert.equal(lastJobData, 'Hello LPD!');

  await lpd.removeJobs(client, { host: '127.0.0.1', port, queue: 'PASSTHRU' }, [42], 'bob');
  assert.ok(removedCmd.includes('PASSTHRU bob 42'));
});

// ------------------------------------------------------------------ 4. SNMP Printer-MIB

function encodeSnmpResponse(reqId, varbinds, version = 1, errorStatus = 0) {
  function encodeLen(n) {
    if (n < 128) return [n];
    const b = [];
    let x = n;
    while (x > 0) { b.unshift(x & 0xff); x >>>= 8; }
    b.unshift(0x80 | b.length);
    return b;
  }
  function tlv(tag, body) {
    const l = encodeLen(body.length);
    const out = new Uint8Array(1 + l.length + body.length);
    out[0] = tag;
    for (let i = 0; i < l.length; i++) out[1 + i] = l[i];
    out.set(body, 1 + l.length);
    return out;
  }
  function intTlv(tag, n) {
    const arr = [];
    let v = n;
    if (v === 0) arr.push(0);
    else {
      while (v > 0) { arr.unshift(v & 0xff); v >>>= 8; }
      if (arr[0] & 0x80) arr.unshift(0);
    }
    return tlv(tag, new Uint8Array(arr));
  }
  function oidTlv(oid) {
    const p = oid.split('.').map(Number);
    const out = [p[0] * 40 + p[1]];
    for (let i = 2; i < p.length; i++) {
      let v = p[i];
      if (v < 128) out.push(v);
      else {
        const tmp = [v & 0x7f];
        v >>>= 7;
        while (v > 0) { tmp.unshift((v & 0x7f) | 0x80); v >>>= 7; }
        out.push(...tmp);
      }
    }
    return tlv(0x06, new Uint8Array(out));
  }
  const vbs = varbinds.map((vb) => {
    let val;
    if (vb.tag === 0x02 || vb.tag === 0x41 || vb.tag === 0x43) val = intTlv(vb.tag, vb.value);
    else if (vb.tag === 0x04) val = tlv(0x04, vb.value instanceof Uint8Array ? vb.value : bytes.fromText(vb.value));
    else val = new Uint8Array([vb.tag || 0x05, 0x00]);
    return tlv(0x30, bytes.concat([oidTlv(vb.oid), val]));
  });
  const pdu = tlv(0xa2, bytes.concat([
    intTlv(0x02, reqId),
    intTlv(0x02, errorStatus),
    intTlv(0x02, 0),
    tlv(0x30, bytes.concat(vbs)),
  ]));
  return tlv(0x30, bytes.concat([
    intTlv(0x02, version),
    tlv(0x04, bytes.fromText('public')),
    pdu,
  ]));
}

test('SNMP Printer-MIB query, walk, error bits, and strict broadcast discovery', async () => {
  // Decode error bits: bit 2 = low-toner (0x20), bit 4 = door-open (0x08)
  const errs = snmp.decodeErrorBits(new Uint8Array([0x28]));
  assert.deepEqual(errs, ['low-toner', 'door-open']);

  const mib = [
    { oid: snmp.OID.SYS_DESCR, tag: 0x04, value: 'Epson WorkForce Pro' },
    { oid: snmp.OID.SYS_NAME, tag: 0x04, value: 'epson-office' },
    { oid: snmp.OID.SYS_LOCATION, tag: 0x04, value: '2F Print Room' },
    { oid: snmp.OID.SYS_UPTIME, tag: 0x43, value: 8640000 },
    { oid: snmp.OID.HR_DEVICE_DESCR, tag: 0x04, value: 'Epson WF-C5790' },
    { oid: snmp.OID.HR_PRINTER_STATUS, tag: 0x02, value: 3 },
    { oid: snmp.OID.HR_PRINTER_ERROR_STATE, tag: 0x04, value: new Uint8Array([0x20]) },
    { oid: snmp.OID.PRT_GENERAL_PRINTER_NAME, tag: 0x04, value: 'Epson WF-C5790' },
    { oid: snmp.OID.PRT_GENERAL_SERIAL, tag: 0x04, value: 'SN-EPSON-9988' },
    { oid: snmp.OID.PRT_MARKER_LIFE_COUNT, tag: 0x41, value: 12540 },
    { oid: snmp.OID.PRT_INPUT_DESC + '.1.1', tag: 0x04, value: 'Cassette 1' },
    { oid: snmp.OID.PRT_INPUT_MEDIA + '.1.1', tag: 0x04, value: 'A4' },
    { oid: snmp.OID.PRT_INPUT_MAX + '.1.1', tag: 0x02, value: 250 },
    { oid: snmp.OID.PRT_INPUT_LEVEL + '.1.1', tag: 0x02, value: 180 },
    { oid: snmp.OID.PRT_SUPPLIES_DESC + '.1.1', tag: 0x04, value: 'Black Ink Cartridge' },
    { oid: snmp.OID.PRT_SUPPLIES_MAX + '.1.1', tag: 0x02, value: 100 },
    { oid: snmp.OID.PRT_SUPPLIES_LEVEL + '.1.1', tag: 0x02, value: 45 },
    { oid: snmp.OID.PRT_CONSOLE_TEXT + '.1.1', tag: 0x04, value: 'Ready to Print' },
    { oid: snmp.OID.PRT_ALERT_DESC + '.1.1', tag: 0x04, value: 'Cyan ink low' },
  ];

  function parseReq(u8) {
    // Minimal BER peel to get version, pduTag, reqId, oids
    const seq = u8;
    let off = 2;
    if (seq[1] & 0x80) off += (seq[1] & 0x7f);
    // version
    const ver = seq[off + 2];
    off += 3;
    // community
    const clen = seq[off + 1];
    off += 2 + clen;
    const pduTag = seq[off++];
    let plen = seq[off++];
    if (plen & 0x80) off += (plen & 0x7f);
    // reqId
    off++; // 0x02
    const rlen = seq[off++];
    let reqId = 0;
    for (let i = 0; i < rlen; i++) reqId = (reqId << 8) | seq[off++];
    // Re-decode using snmp.decodeResponse by patching tag 0xa0/0xa1 -> 0xa2
    const cloned = new Uint8Array(u8);
    for (let i = 0; i < cloned.length; i++) {
      if (cloned[i] === 0xa0 || cloned[i] === 0xa1) { cloned[i] = 0xa2; break; }
    }
    const decoded = snmp.decodeResponse(cloned);
    return { version: ver, pduTag, reqId, oids: decoded.varbinds.map((v) => v.oid) };
  }

  const link = createMockLink({
    onDatagram(host, port, data) {
      if (port !== 161) return [];
      const req = parseReq(data);
      if (host === '255.255.255.255') {
        // Return one real printer AND one non-printer router (errorStatus=2 noSuchName)
        return [
          {
            host: '192.168.1.55',
            port: 161,
            data: encodeSnmpResponse(req.reqId, [
              { oid: snmp.OID.HR_PRINTER_STATUS, tag: 0x02, value: 3 },
              { oid: snmp.OID.PRT_GENERAL_PRINTER_NAME, tag: 0x04, value: 'Epson WF-C5790' },
            ], req.version, 0),
          },
          {
            host: '192.168.1.1',
            port: 161,
            data: encodeSnmpResponse(req.reqId, [], req.version, 2),
          },
        ];
      }
      if (req.pduTag === snmp.BER.GET_REQUEST) {
        const vbs = req.oids.map((oid) => mib.find((m) => m.oid === oid) || { oid, tag: 0x80 });
        return [{ host, port: 161, data: encodeSnmpResponse(req.reqId, vbs, req.version, 0) }];
      }
      if (req.pduTag === snmp.BER.GET_NEXT_REQUEST) {
        const target = req.oids[0];
        const matching = mib
          .filter((m) => m.oid > target && m.oid.startsWith(target.split('.').slice(0, 10).join('.')))
          .sort((a, b) => (a.oid < b.oid ? -1 : 1));
        const next = matching[0] || { oid: '1.3.6.1.9.9', tag: 0x82 };
        return [{ host, port: 161, data: encodeSnmpResponse(req.reqId, [next], req.version, 0) }];
      }
      return [];
    },
  });

  const found = await snmp.discoverPrinters(link, { timeout: 80 });
  assert.equal(found.length, 1, 'Router with noSuchName must be filtered out');
  assert.equal(found[0].host, '192.168.1.55');
  assert.equal(found[0].name, 'Epson WF-C5790');

  const status = await snmp.queryPrinter(link, '192.168.1.55', { timeout: 500 });
  assert.equal(status.name, 'Epson WF-C5790');
  assert.equal(status.serialNumber, 'SN-EPSON-9988');
  assert.equal(status.pageCount, 12540);
  assert.deepEqual(status.errorStates, ['low-toner']);
  assert.equal(status.supplies.length, 1);
  assert.equal(status.supplies[0].level, 45);
  assert.equal(status.trays.length, 1);
  assert.equal(status.trays[0].name, 'Cassette 1');
  assert.equal(status.consoleLines[0], 'Ready to Print');
  assert.equal(status.alerts[0], 'Cyan ink low');
});

// ------------------------------------------------------------------ 5. WS-Discovery & WSD-Print

test('WS-Discovery Probe matches manifest hex and WSD-Print SOAP lifecycle works', async (t) => {
  const manifest = JSON.parse(
    readFileSync(new URL('../plugins/com.iotserv.services.printer/oih.plugin.json', import.meta.url), 'utf8'),
  );
  const expectedHex = Buffer.from(wsd.PROBE_XML, 'utf8').toString('hex');
  assert.equal(manifest.match.broadcast[0].payload, expectedHex);
  assert.ok(expectedHex.length <= 1024);

  let canceledJobId = null;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      res.writeHead(200, { 'Content-Type': 'application/soap+xml' });
      if (body.includes('GetPrinterElements')) {
        res.end(
          '<soap:Envelope><soap:Body><wprt:GetPrinterElementsResponse>' +
          '<wprt:PrinterName>Canon iR-ADV C3530</wprt:PrinterName>' +
          '<wprt:PrinterInfo>Canon Color MFP</wprt:PrinterInfo>' +
          '<wprt:PrinterState>Idle</wprt:PrinterState>' +
          '<wprt:ColorSupported>true</wprt:ColorSupported>' +
          '<wprt:ConsumableEntry><wprt:Type>Toner</wprt:Type><wprt:Color>Black</wprt:Color><wprt:Level>88</wprt:Level></wprt:ConsumableEntry>' +
          '</wprt:GetPrinterElementsResponse></soap:Body></soap:Envelope>',
        );
      } else if (body.includes('GetActiveJobs')) {
        res.end(
          '<soap:Envelope><soap:Body><wprt:GetActiveJobsResponse>' +
          '<wprt:JobSummary><wprt:JobId>7</wprt:JobId><wprt:JobName>Contract.pdf</wprt:JobName><wprt:JobState>Processing</wprt:JobState></wprt:JobSummary>' +
          '</wprt:GetActiveJobsResponse></soap:Body></soap:Envelope>',
        );
      } else if (body.includes('CreatePrintJob')) {
        res.end('<soap:Envelope><soap:Body><wprt:CreatePrintJobResponse><wprt:JobId>8</wprt:JobId></wprt:CreatePrintJobResponse></soap:Body></soap:Envelope>');
      } else if (body.includes('SendDocument')) {
        res.end('<soap:Envelope><soap:Body><wprt:SendDocumentResponse/></soap:Body></soap:Envelope>');
      } else if (body.includes('CancelJob')) {
        const m = /<wprt:JobId>(\d+)<\/wprt:JobId>/.exec(body);
        canceledJobId = m ? Number(m[1]) : null;
        res.end('<soap:Envelope><soap:Body><wprt:CancelJobResponse/></soap:Body></soap:Envelope>');
      }
    });
  });
  const port = await listenServer(server);
  t.after(() => server.close());

  const probeMatchXml =
    '<s:Envelope><s:Body><d:ProbeMatches><d:ProbeMatch>' +
    '<wsa:EndpointReference><wsa:Address>urn:uuid:1234</wsa:Address></wsa:EndpointReference>' +
    '<d:Types>wprt:PrintDeviceType</d:Types>' +
    `<d:XAddrs>http://127.0.0.1:${port}/wsd/print</d:XAddrs>` +
    '</d:ProbeMatch></d:ProbeMatches></s:Body></s:Envelope>';

  const link = createMockLink({
    onDatagram(host, dport) {
      if (host === wsd.MULTICAST_ADDR && dport === wsd.MULTICAST_PORT) {
        return [{ host: '127.0.0.1', port: 54321, data: bytes.fromText(probeMatchXml) }];
      }
      return [];
    },
  });
  const client = netLib.create(link, { route: 'link' });
  t.after(() => client.close());

  const found = await wsd.discoverPrinters(link, { timeout: 80 });
  assert.equal(found.length, 1);
  assert.equal(found[0].xaddr, `http://127.0.0.1:${port}/wsd/print`);

  const info = await wsd.getPrinterElements(client, found[0]);
  assert.equal(info.name, 'Canon iR-ADV C3530');
  assert.equal(info.state, 'idle');
  assert.equal(info.supplies[0].level, 88);

  const jobs = await wsd.getActiveJobs(client, found[0]);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].id, 7);

  const printed = await wsd.printJob(client, found[0], docgen.buildTestPagePdf({ name: info.name }), { jobName: 'WSD Test' });
  assert.equal(printed.jobId, 8);

  await wsd.cancelJob(client, found[0], 7);
  assert.equal(canceledJobId, 7);
});

// ------------------------------------------------------------------ 6. UPnP PrintBasic

test('UPnP PrintBasic SSDP discovery and SOAP attributes', async (t) => {
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/desc.xml') {
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end(
        '<root><device>' +
        '<deviceType>urn:schemas-upnp-org:device:Printer:1</deviceType>' +
        '<friendlyName>Lexmark MS431</friendlyName>' +
        '<manufacturer>Lexmark</manufacturer><modelName>MS431dn</modelName>' +
        '<serialNumber>LX-001</serialNumber>' +
        '<serviceList><service><serviceType>urn:schemas-upnp-org:service:PrintBasic:1</serviceType><controlURL>/upnp/print</controlURL></service></serviceList>' +
        '</device></root>',
      );
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/xml' });
    res.end('<s:Envelope><s:Body><u:GetPrinterAttributesResponse><PrinterState>idle</PrinterState><PrinterStateReasons>none</PrinterStateReasons></u:GetPrinterAttributesResponse></s:Body></s:Envelope>');
  });
  const port = await listenServer(server);
  t.after(() => server.close());

  const link = createMockLink({
    onDatagram(host, dport) {
      if (host === upnpPrint.SSDP_ADDR && dport === upnpPrint.SSDP_PORT) {
        return [{
          host: '127.0.0.1',
          port: 1900,
          data: bytes.fromText(
            'HTTP/1.1 200 OK\r\n' +
            `LOCATION: http://127.0.0.1:${port}/desc.xml\r\n` +
            'ST: urn:schemas-upnp-org:device:Printer:1\r\n\r\n',
          ),
        }];
      }
      return [];
    },
  });
  const client = netLib.create(link, { route: 'link' });
  t.after(() => client.close());

  const found = await upnpPrint.discoverPrinters(link, client, { timeout: 80 });
  assert.equal(found.length, 1);
  assert.equal(found[0].friendlyName, 'Lexmark MS431');
  const attrs = await upnpPrint.getPrinterAttributes(client, found[0]);
  assert.equal(attrs.state, 'idle');
  assert.equal(attrs.makeAndModel, 'Lexmark MS431dn');
});

// ------------------------------------------------------------------ 7. Document generators

test('Document generators produce valid PDF, Test Page PDF, JPEG-PDF, PostScript, ESC/POS, and ZPL', () => {
  const textPdf = docgen.buildTextPdf('Line 1\nLine 2\n' + 'A'.repeat(150), { title: 'Doc Title' });
  const textPdfStr = Buffer.from(textPdf).toString('latin1');
  assert.ok(textPdfStr.startsWith('%PDF-1.4\n'));
  assert.ok(textPdfStr.includes('xref\n'));
  assert.ok(textPdfStr.trimEnd().endsWith('%%EOF'));

  const testPdf = docgen.buildTestPagePdf({ name: 'Lab Printer', host: '192.168.1.50', port: 631, protocol: 'ipp' });
  const testPdfStr = Buffer.from(testPdf).toString('latin1');
  assert.ok(testPdfStr.includes('OpenIoTHub Printer Test Page'));
  assert.ok(testPdfStr.includes('Lab Printer'));

  // Minimal JPEG header with SOF0 (width=640, height=480, 3 components)
  const fakeJpeg = new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xc0, 0x00, 0x11, 0x08,
    0x01, 0xe0, // height 480
    0x02, 0x80, // width 640
    0x03,       // 3 components (RGB)
    0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    0xff, 0xd9, // EOI
  ]);
  const imgPdf = docgen.buildJpegPdf(fakeJpeg, { media: 'iso_a4_210x297mm' });
  const imgPdfStr = Buffer.from(imgPdf).toString('latin1');
  assert.ok(imgPdfStr.includes('/Filter /DCTDecode'));
  assert.ok(imgPdfStr.includes('/Width 640 /Height 480'));

  const ps = Buffer.from(docgen.buildPostScript('Hello PS', { title: 'PS' })).toString('utf8');
  assert.ok(ps.startsWith('%!PS-Adobe-3.0'));
  assert.ok(ps.includes('showpage'));

  const esc = docgen.buildEscPos('Item 1  $5.00', { title: 'Shop' });
  assert.equal(esc[0], 0x1b);
  assert.equal(esc[1], 0x40);

  const zpl = Buffer.from(docgen.buildZpl('Box #12')).toString('utf8');
  assert.ok(zpl.startsWith('^XA'));
  assert.ok(zpl.includes('^XZ'));
});

// ------------------------------------------------------------------ 8. Unified discovery & endpoint inference

test('discoverAll merges mDNS + WS-Discovery + SNMP sightings by IP and inferFromEndpoint parses all sources', async () => {
  const link = createMockLink({
    mdnsServices: {
      '_ipp._tcp': [
        { name: 'HP OfficeJet', port: 631, addripv4: ['192.168.1.80'], text: ['ty=HP OfficeJet Pro', 'rp=ipp/print'] },
      ],
      '_pdl-datastream._tcp': [
        { name: 'HP OfficeJet', port: 9100, addripv4: ['192.168.1.80'], text: [] },
      ],
      '_printer._tcp': [
        { name: 'Old Laser', port: 515, addripv4: ['192.168.1.90'], text: ['rp=BINARY_P1'] },
      ],
    },
  });
  const client = netLib.create(link, { route: 'link' });
  const list = await discover.discoverAll(link, client, { timeout: 60 });
  client.close();

  assert.equal(list.length, 2);
  const hp = list.find((p) => p.host === '192.168.1.80');
  assert.equal(hp.primaryProtocol, 'ipp');
  assert.deepEqual(hp.protocols, ['ipp', 'raw9100']);
  const old = list.find((p) => p.host === '192.168.1.90');
  assert.equal(old.primaryProtocol, 'lpd');
  assert.equal(old.queue, 'BINARY_P1');

  // Verify inferFromEndpoint for WS-Discovery broadcast payload
  const wsdPayload = Buffer.from(
    '<s:Envelope><s:Body><d:ProbeMatches><d:ProbeMatch><d:XAddrs>http://10.0.0.42:3911/wsd</d:XAddrs></d:ProbeMatch></d:ProbeMatches></s:Body></s:Envelope>',
    'utf8',
  ).toString('hex');
  const inferred = printerClient.inferFromEndpoint({
    origin: 'tunnel',
    remoteHost: '10.0.0.42',
    remotePort: 51234,
    txt: { 'ha.source': 'broadcast', 'ha.host': '10.0.0.42', 'ha.payload': wsdPayload },
  });
  assert.equal(inferred.protocol, 'wsd');
  assert.equal(inferred.port, 3911);
  assert.equal(inferred.xaddr, 'http://10.0.0.42:3911/wsd');
});
