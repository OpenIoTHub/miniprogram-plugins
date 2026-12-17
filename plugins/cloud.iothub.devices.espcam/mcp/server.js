'use strict';

const cam = require('../utils/cam.js');

const NOT_ESPCAM = 'the device did not answer like an ESPCAM camera';

function parseJson(body) {
  try {
    const parsed = JSON.parse(body);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(NOT_ESPCAM);
    }
    return parsed;
  } catch (_) {
    throw new Error(NOT_ESPCAM);
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') {
    throw new Error('Missing device endpoint.');
  }

  if (name === 'get_status') {
    const res = await oih.http({
      method: 'GET',
      path: '/status',
      timeoutMs: 8000,
      checkStatus: true,
    });
    const s = parseJson(res.body);
    if (s.framesize == null && typeof s.sensor_name !== 'string') {
      throw new Error(NOT_ESPCAM);
    }
    return {
      name: s.name || '',
      sensor_name: s.sensor_name || '',
      framesize: s.framesize,
      resolution: cam.frameSizeLabel(s.framesize),
      quality: s.quality,
      brightness: s.brightness,
      contrast: s.contrast,
      saturation: s.saturation,
      special_effect: s.special_effect,
      wb_mode: s.wb_mode,
      hmirror: Boolean(s.hmirror),
      vflip: Boolean(s.vflip),
      has_led: Boolean(s.has_led),
      led_intensity: s.led_intensity || 0,
    };
  }

  if (name === 'set_control') {
    const key = String((args && args.var) || '').trim();
    const val = Number(args && args.val);
    if (!cam.isAllowedControl(key) || !Number.isInteger(val)) {
      throw new Error('Invalid control name or integer value.');
    }
    const res = await oih.http({
      method: 'POST',
      path: '/control',
      body: { var: key, val },
      timeoutMs: 8000,
      checkStatus: true,
    });
    const s = parseJson(res.body);
    return { ok: true, var: key, val, resolution: cam.frameSizeLabel(s.framesize) };
  }

  if (name === 'set_led') {
    const intensity = Number(args && args.intensity);
    if (!Number.isInteger(intensity) || intensity < 0 || intensity > 255) {
      throw new Error('intensity must be an integer between 0 and 255.');
    }
    const res = await oih.http({
      method: 'POST',
      path: '/control',
      body: { var: 'led_intensity', val: intensity },
      timeoutMs: 8000,
      checkStatus: true,
    });
    const s = parseJson(res.body);
    return { ok: true, led_intensity: s.led_intensity != null ? s.led_intensity : intensity };
  }

  throw new Error(`Unknown tool "${name}".`);
}

module.exports = { call };
