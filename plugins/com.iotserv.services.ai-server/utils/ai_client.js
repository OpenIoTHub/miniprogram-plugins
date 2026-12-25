'use strict';

var bytes = require('./libs/bytes/bytes.js');
var net = require('./libs/net/index.js');
var endpointHelper = require('./endpoint_helper.js');

function inferTarget(endpoint, link, hints) {
  var h = hints || {};
  var txt = (endpoint && endpoint.txt) || {};
  var mdnsType = String((endpoint && endpoint.mdnsType) || txt['ha.type'] || h.mdnsType || '').toLowerCase();
  var protocol = h.protocol || 'auto';
  var defaultPort = 11434;
  if (mdnsType.indexOf('_wyoming._tcp') >= 0) {
    protocol = 'wyoming';
    defaultPort = 10200;
  } else if (mdnsType.indexOf('_ollama._tcp') >= 0) {
    protocol = 'ollama';
    defaultPort = 11434;
  } else if (mdnsType.indexOf('_llama-cpp._tcp') >= 0 || mdnsType.indexOf('_vllm._tcp') >= 0 || mdnsType.indexOf('_localai._tcp') >= 0 || mdnsType.indexOf('_openai._tcp') >= 0) {
    protocol = 'openai';
    defaultPort = 8000;
  }
  var base = endpointHelper.resolveEndpoint(endpoint, link, h, defaultPort);
  if (h.protocol && h.protocol !== 'auto') protocol = h.protocol;
  else if (protocol === 'auto') {
    if (base.port === 10200 || base.port === 10300 || base.port === 10400) protocol = 'wyoming';
    else if (base.port === 11434) protocol = 'ollama';
    else protocol = 'auto';
  }
  return {
    host: base.host,
    realHost: base.realHost,
    port: base.port,
    protocol: protocol,
    apiKey: h.apiKey || '',
    name: h.name || base.name || 'Local AI Server'
  };
}

function encodeWyomingEvent(type, dataObj, payloadBytes) {
  var dataBytes = dataObj && Object.keys(dataObj).length > 0
    ? bytes.fromText(JSON.stringify(dataObj))
    : new Uint8Array(0);
  var payload = payloadBytes ? bytes.of(payloadBytes) : new Uint8Array(0);
  var header = { type: type, version: '1.5.2' };
  if (dataBytes.length > 0) header.data_length = dataBytes.length;
  if (payload.length > 0) header.payload_length = payload.length;
  var headBytes = bytes.fromText(JSON.stringify(header) + '\n');
  return bytes.concat(headBytes, dataBytes, payload);
}

function parseWyomingStream(buf) {
  var events = [];
  var offset = 0;
  while (offset < buf.length) {
    var nl = -1;
    for (var i = offset; i < buf.length; i++) {
      if (buf[i] === 10) { nl = i; break; }
    }
    if (nl < 0) break;
    var headerText = bytes.decodeText(buf.subarray(offset, nl)).trim();
    if (!headerText) { offset = nl + 1; continue; }
    var header;
    try {
      header = JSON.parse(headerText);
    } catch (e) {
      break;
    }
    var dataLen = Number(header.data_length) || 0;
    var payloadLen = Number(header.payload_length) || 0;
    var totalEnd = nl + 1 + dataLen + payloadLen;
    if (buf.length < totalEnd) break;
    var data = header.data || {};
    if (dataLen > 0) {
      var extraText = bytes.decodeText(buf.subarray(nl + 1, nl + 1 + dataLen));
      try {
        data = Object.assign({}, data, JSON.parse(extraText));
      } catch (e) {}
    }
    var payload = payloadLen > 0 ? buf.subarray(nl + 1 + dataLen, totalEnd) : new Uint8Array(0);
    events.push({ type: header.type, data: data, payload: payload });
    offset = totalEnd;
  }
  return { events: events, rest: buf.subarray(offset) };
}

function buildWavHeader(pcmBytesLength, rate, width, channels) {
  var byteRate = rate * channels * width;
  var blockAlign = channels * width;
  var w = new bytes.Writer(true);
  w.text('RIFF').u32(36 + pcmBytesLength).text('WAVE');
  w.text('fmt ').u32(16).u16(1).u16(channels).u32(rate).u32(byteRate).u16(blockAlign).u16(width * 8);
  w.text('data').u32(pcmBytesLength);
  return w.finish();
}

function wyomingSession(link, target, outgoingBytes, stopOnType, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var conn = net.connect(link, target.host, target.port || 10200, { timeout: timeoutMs || 8000 });
    var buf = new Uint8Array(0);
    var collected = [];
    var done = false;
    var timer = setTimeout(function () {
      if (!done) {
        done = true;
        conn.close();
        reject(new Error('Wyoming TCP session timed out'));
      }
    }, timeoutMs || 8000);

    conn.on('connect', function () {
      conn.write(outgoingBytes);
    });

    conn.on('data', function (chunk) {
      if (done) return;
      buf = bytes.concat(buf, chunk);
      var parsed = parseWyomingStream(buf);
      buf = parsed.rest;
      for (var i = 0; i < parsed.events.length; i++) {
        var ev = parsed.events[i];
        collected.push(ev);
        if (ev.type === stopOnType || ev.type === 'error') {
          done = true;
          clearTimeout(timer);
          conn.close();
          if (ev.type === 'error') return reject(new Error((ev.data && ev.data.text) || 'Wyoming error'));
          return resolve(collected);
        }
      }
    });

    conn.on('close', function (ev) {
      if (!done) {
        done = true;
        clearTimeout(timer);
        if (collected.length > 0) resolve(collected);
        else reject((ev && ev.error) || new Error('Wyoming socket closed'));
      }
    });
  });
}

async function describeWyoming(link, target) {
  var events = await wyomingSession(link, target, encodeWyomingEvent('describe', {}, null), 'info', 6000);
  var info = (events[0] && events[0].data) || {};
  var programs = [];
  ['asr', 'tts', 'wake', 'handle', 'intent'].forEach(function (domain) {
    (info[domain] || []).forEach(function (prog) {
      var items = prog.models || prog.voices || [];
      programs.push({
        domain: domain,
        name: prog.name || domain,
        version: prog.version || '',
        description: prog.description || '',
        models: items.map(function (m) {
          return { name: m.name, languages: m.languages || [] };
        })
      });
    });
  });
  return {
    protocol: 'wyoming',
    host: target.realHost || target.host,
    port: target.port,
    name: (programs[0] && programs[0].name) || target.name || 'Wyoming Voice Service',
    version: info.version || (programs[0] && programs[0].version) || '1.5.2',
    programs: programs,
    models: programs.reduce(function (acc, p) {
      p.models.forEach(function (m) { acc.push({ name: m.name, family: p.domain }); });
      return acc;
    }, [])
  };
}

async function wyomingSynthesize(link, target, text, voiceName) {
  var data = { text: String(text || '') };
  if (voiceName) data.voice = { name: voiceName };
  var events = await wyomingSession(link, target, encodeWyomingEvent('synthesize', data, null), 'audio-stop', 12000);
  var rate = 22050;
  var width = 2;
  var channels = 1;
  var chunks = [];
  events.forEach(function (ev) {
    if (ev.type === 'audio-start') {
      rate = Number(ev.data.rate) || 22050;
      width = Number(ev.data.width) || 2;
      channels = Number(ev.data.channels) || 1;
    } else if (ev.type === 'audio-chunk' && ev.payload.length > 0) {
      chunks.push(ev.payload);
    }
  });
  var pcm = chunks.length > 0 ? bytes.concat(chunks) : new Uint8Array(0);
  var wav = bytes.concat(buildWavHeader(pcm.length, rate, width, channels), pcm);
  var durationMs = rate * width * channels > 0 ? Math.round((pcm.length / (rate * width * channels)) * 1000) : 0;
  return {
    rate: rate,
    width: width,
    channels: channels,
    pcmBytes: pcm.length,
    wavBytes: wav.length,
    durationMs: durationMs,
    wavBase64Preview: bytes.toBase64(wav.subarray(0, Math.min(128, wav.length)))
  };
}

function bearerHeaders(target) {
  var h = {};
  if (target.apiKey) h['Authorization'] = 'Bearer ' + target.apiKey;
  return h;
}

async function detectProtocol(client, target) {
  if (target.protocol && target.protocol !== 'auto') return target.protocol;
  var ol = await client.request({ host: target.host, port: target.port, path: '/api/version', timeout: 3000 }).catch(function () { return null; });
  if (ol && ol.ok) return 'ollama';
  var oa = await client.request({ host: target.host, port: target.port, path: '/v1/models', headers: bearerHeaders(target), timeout: 3000 }).catch(function () { return null; });
  if (oa && oa.ok) return 'openai';
  return 'wyoming';
}

async function getStatus(link, client, target) {
  var proto = await detectProtocol(client, target);
  if (proto === 'wyoming') return describeWyoming(link, target);

  if (proto === 'ollama') {
    var ver = await client.json({ host: target.host, port: target.port, path: '/api/version' }).catch(function () { return {}; });
    var tags = await client.json({ host: target.host, port: target.port, path: '/api/tags' });
    var ps = await client.json({ host: target.host, port: target.port, path: '/api/ps' }).catch(function () { return { models: [] }; });
    var models = ((tags && tags.models) || []).map(function (m) {
      return {
        name: m.name,
        sizeMb: m.size ? Math.round(m.size / 1048576) : 0,
        family: (m.details && m.details.family) || '',
        paramSize: (m.details && m.details.parameter_size) || ''
      };
    });
    var running = ((ps && ps.models) || []).map(function (m) { return m.name; });
    return {
      protocol: 'ollama',
      host: target.realHost || target.host,
      port: target.port,
      name: target.name || 'Ollama Server',
      version: (ver && ver.version) || '',
      models: models,
      runningModels: running
    };
  }

  var oaModels = await client.json({
    host: target.host,
    port: target.port,
    path: '/v1/models',
    headers: bearerHeaders(target)
  });
  var list = ((oaModels && oaModels.data) || []).map(function (m) {
    return { name: m.id, family: m.owned_by || 'openai' };
  });
  return {
    protocol: 'openai',
    host: target.realHost || target.host,
    port: target.port,
    name: target.name || 'OpenAI / Local LLM',
    version: 'v1',
    models: list,
    runningModels: []
  };
}

async function chat(client, target, opts) {
  var proto = await detectProtocol(client, target);
  var o = opts || {};
  var model = o.model;
  if (!model) {
    var st = await getStatus(null, client, Object.assign({}, target, { protocol: proto }));
    model = (st.models && st.models[0] && st.models[0].name) || 'llama3.2';
  }
  var messages = [];
  if (o.system) messages.push({ role: 'system', content: o.system });
  if (Array.isArray(o.messages) && o.messages.length > 0) {
    messages = messages.concat(o.messages);
  } else {
    messages.push({ role: 'user', content: String(o.prompt || '') });
  }

  if (proto === 'ollama') {
    var res = await client.json({
      host: target.host,
      port: target.port,
      method: 'POST',
      path: '/api/chat',
      timeout: 60000,
      json: { model: model, messages: messages, stream: false }
    });
    return {
      protocol: 'ollama',
      model: res.model || model,
      reply: (res.message && res.message.content) || '',
      evalCount: res.eval_count || 0
    };
  }

  var oaRes = await client.json({
    host: target.host,
    port: target.port,
    method: 'POST',
    path: '/v1/chat/completions',
    headers: bearerHeaders(target),
    timeout: 60000,
    json: { model: model, messages: messages, stream: false }
  });
  var choice = (oaRes && oaRes.choices && oaRes.choices[0]) || {};
  return {
    protocol: 'openai',
    model: (oaRes && oaRes.model) || model,
    reply: (choice.message && choice.message.content) || ''
  };
}

async function manageOllamaModel(client, target, action, modelName) {
  if (action === 'delete') {
    var del = await client.request({
      host: target.host,
      port: target.port,
      method: 'DELETE',
      path: '/api/delete',
      json: { name: modelName }
    });
    if (!del.ok) throw new Error('Ollama delete HTTP ' + del.status);
    return { action: 'delete', model: modelName, ok: true };
  }
  var pull = await client.json({
    host: target.host,
    port: target.port,
    method: 'POST',
    path: '/api/pull',
    timeout: 60000,
    json: { name: modelName, stream: false }
  });
  return { action: 'pull', model: modelName, status: (pull && pull.status) || 'success', ok: true };
}

module.exports = {
  inferTarget: inferTarget,
  encodeWyomingEvent: encodeWyomingEvent,
  parseWyomingStream: parseWyomingStream,
  describeWyoming: describeWyoming,
  wyomingSynthesize: wyomingSynthesize,
  getStatus: getStatus,
  chat: chat,
  manageOllamaModel: manageOllamaModel
};
