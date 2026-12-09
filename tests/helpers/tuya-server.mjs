// A local stand-in for the Tuya cloud API of one cloud project, for the tests
// of libs/protocols/tuya-cloud and the Tuya Cloud page: it checks every
// signature with node:crypto, issues and refreshes tokens, pages the linked
// accounts' devices, and answers specifications, status and commands.

import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';

import { cloudServer } from './cloud-link.mjs';

export const HOST = 'openapi.tuyaeu.com';
export const CLIENT_ID = 'project-access-id';
export const SECRET = 'project-access-secret';

/** The sign the stand-in expects for a request of cloudServer(). */
export function expectedSign(request, accessToken) {
  const keys = Object.keys(request.query).sort();
  const url = keys.length ? `${request.path}?${keys.map((key) => `${key}=${request.query[key]}`).join('&')}` : request.path;
  const text = [request.method, createHash('sha256').update(request.body).digest('hex'), '', url].join('\n');
  return createHmac('sha256', SECRET)
    .update(CLIENT_ID + (accessToken ?? '') + request.headers.t + (request.headers.nonce ?? '') + text)
    .digest('hex')
    .toUpperCase();
}

export const LIGHT_SPEC = {
  category: 'dj',
  functions: [
    { code: 'switch_led', type: 'Boolean', values: '{}' },
    { code: 'work_mode', type: 'Enum', values: '{"range":["white","colour","scene","music"]}' },
    { code: 'bright_value_v2', type: 'Integer', values: '{"min":10,"max":1000,"scale":0,"step":1}' },
    { code: 'temp_value_v2', type: 'Integer', values: '{"min":0,"max":1000,"scale":0,"step":1}' },
    { code: 'colour_data_v2', type: 'Json', values: '{"h":{"min":0,"max":360},"s":{"min":0,"max":1000},"v":{"min":0,"max":1000}}' },
    { code: 'countdown_1', type: 'Integer', values: '{"min":0,"max":86400,"scale":0,"step":1}' },
  ],
  status: [
    { code: 'switch_led', type: 'Boolean', values: '{}' },
    { code: 'work_mode', type: 'Enum', values: '{"range":["white","colour","scene","music"]}' },
    { code: 'bright_value_v2', type: 'Integer', values: '{"min":10,"max":1000,"scale":0,"step":1}' },
    { code: 'temp_value_v2', type: 'Integer', values: '{"min":0,"max":1000,"scale":0,"step":1}' },
    { code: 'colour_data_v2', type: 'Json', values: '{}' },
  ],
};

export const SOCKET_SPEC = {
  category: 'cz',
  functions: [
    { code: 'switch_1', type: 'Boolean', values: '{}' },
    { code: 'countdown_1', type: 'Integer', values: '{"unit":"s","min":0,"max":86400,"scale":0,"step":1}' },
    { code: 'relay_status', type: 'Enum', values: '{"range":["power_off","power_on","last"]}' },
    { code: 'child_lock', type: 'Boolean', values: '{}' },
  ],
  status: [
    { code: 'switch_1', type: 'Boolean', values: '{}' },
    { code: 'cur_power', type: 'Integer', values: '{"unit":"W","min":0,"max":50000,"scale":1,"step":1}' },
    { code: 'cur_voltage', type: 'Integer', values: '{"unit":"V","min":0,"max":5000,"scale":1,"step":1}' },
    { code: 'cur_current', type: 'Integer', values: '{"unit":"mA","min":0,"max":30000,"scale":0,"step":1}' },
    { code: 'add_ele', type: 'Integer', values: '{"unit":"kwh","min":0,"max":50000,"scale":3,"step":100}' },
    { code: 'relay_status', type: 'Enum', values: '{"range":["power_off","power_on","last"]}' },
    { code: 'child_lock', type: 'Boolean', values: '{}' },
  ],
};

export const CURTAIN_SPEC = {
  category: 'cl',
  functions: [
    { code: 'control', type: 'Enum', values: '{"range":["open","stop","close","continue"]}' },
    { code: 'percent_control', type: 'Integer', values: '{"unit":"%","min":0,"max":100,"scale":0,"step":1}' },
  ],
  status: [
    { code: 'control', type: 'Enum', values: '{"range":["open","stop","close","continue"]}' },
    { code: 'percent_control', type: 'Integer', values: '{"unit":"%","min":0,"max":100,"scale":0,"step":1}' },
    { code: 'percent_state', type: 'Integer', values: '{"unit":"%","min":0,"max":100,"scale":0,"step":1}' },
  ],
};

export const SENSOR_SPEC = {
  category: 'wsdcg',
  functions: [],
  status: [
    { code: 'va_temperature', type: 'Integer', values: '{"unit":"℃","min":-200,"max":600,"scale":1,"step":1}' },
    { code: 'va_humidity', type: 'Integer', values: '{"unit":"%","min":0,"max":100,"scale":0,"step":1}' },
    { code: 'battery_percentage', type: 'Integer', values: '{"unit":"%","min":0,"max":100,"scale":0,"step":1}' },
    { code: 'pir', type: 'Enum', values: '{"range":["pir","none"]}' },
    { code: 'doorcontact_state', type: 'Boolean', values: '{}' },
    { code: 'battery_state', type: 'Enum', values: '{"range":["low","middle","high"]}' },
  ],
};

export const THERMOSTAT_SPEC = {
  category: 'wk',
  functions: [
    { code: 'switch', type: 'Boolean', values: '{}' },
    { code: 'temp_set', type: 'Integer', values: '{"unit":"℃","min":50,"max":350,"scale":1,"step":5}' },
    { code: 'mode', type: 'Enum', values: '{"range":["auto","manual","holiday"]}' },
  ],
  status: [
    { code: 'switch', type: 'Boolean', values: '{}' },
    { code: 'temp_set', type: 'Integer', values: '{"unit":"℃","min":50,"max":350,"scale":1,"step":5}' },
    { code: 'temp_current', type: 'Integer', values: '{"unit":"℃","min":-100,"max":500,"scale":1,"step":1}' },
    { code: 'mode', type: 'Enum', values: '{"range":["auto","manual","holiday"]}' },
  ],
};

export const SPECS = { bf_light_1: LIGHT_SPEC, bf_plug_1: SOCKET_SPEC, bf_curtain_1: CURTAIN_SPEC };

export const STATUS = {
  bf_light_1: [
    { code: 'switch_led', value: true },
    { code: 'work_mode', value: 'white' },
    { code: 'bright_value_v2', value: 505 },
    { code: 'temp_value_v2', value: 500 },
    { code: 'colour_data_v2', value: '{"h":120,"s":500,"v":1000}' },
  ],
  bf_plug_1: [
    { code: 'switch_1', value: false },
    { code: 'cur_power', value: 123 },
    { code: 'cur_voltage', value: 2301 },
    { code: 'cur_current', value: 540 },
    { code: 'add_ele', value: 1500 },
    { code: 'relay_status', value: 'last' },
    { code: 'child_lock', value: false },
  ],
  bf_curtain_1: [
    { code: 'control', value: 'stop' },
    { code: 'percent_control', value: 40 },
    { code: 'percent_state', value: 35 },
  ],
};

export const DEVICES = [
  { id: 'bf_light_1', name: 'Desk lamp', category: 'dj', product_name: 'Smart bulb', online: true, status: STATUS.bf_light_1 },
  { id: 'bf_plug_1', name: 'Kettle plug', category: 'cz', product_name: 'Smart plug', online: true, status: [] },
  { id: 'bf_curtain_1', name: 'Living curtain', category: 'cl', product_name: 'Curtain motor', online: false },
];

/**
 * The stand-in. `expired` lists access tokens the cloud calls expired
 * (code 1010); `fail` maps a path to a code it answers; `refreshFails`
 * refuses refresh tokens; `pageSize` splits the device list into pages.
 * `state` counts tokens and refreshes and lists commands and status batches.
 */
export async function tuyaServer(t, { expired = [], fail = {}, refreshFails = false, pageSize = 2 } = {}) {
  const state = { tokens: 0, refreshes: 0, commands: [], statusBatches: [], issued: new Set() };
  const server = await cloudServer(t, (request) => {
    const { headers } = request;
    const token = headers.access_token;
    if (headers.client_id !== CLIENT_ID || headers.sign_method !== 'HMAC-SHA256' || !/^\d{13}$/.test(headers.t)) {
      return { json: { success: false, code: 1005, msg: 'clientId invalid' } };
    }
    if (headers.sign !== expectedSign(request, token)) return { json: { success: false, code: 1004, msg: 'sign invalid' } };
    if (fail[request.path]) return { json: { success: false, code: fail[request.path], msg: 'failed' } };
    const issue = () => {
      const n = state.issued.size;
      const access = `A${n}`;
      state.issued.add(access);
      return { json: { success: true, t: Date.now(), result: { access_token: access, refresh_token: `R${n}`, expire_time: 7200, uid: 'eu123' } } };
    };
    if (request.path === '/v1.0/token') {
      assert.equal(token, undefined);
      assert.equal(request.query.grant_type, '1');
      state.tokens += 1;
      return issue();
    }
    if (/^\/v1\.0\/token\/(.+)$/.test(request.path)) {
      assert.equal(token, undefined);
      if (refreshFails) return { json: { success: false, code: 1107, msg: 'code invalid' } };
      state.refreshes += 1;
      return issue();
    }
    if (!state.issued.has(token)) return { json: { success: false, code: 1011, msg: 'token invalid' } };
    if (expired.includes(token)) return { json: { success: false, code: 1010, msg: 'token is expired' } };
    if (request.path === '/v1.0/iot-01/associated-users/devices') {
      const start = request.query.last_row_key ? Number(request.query.last_row_key) : 0;
      assert.equal(request.query.size, '50');
      const devices = DEVICES.slice(start, start + pageSize);
      const more = start + pageSize < DEVICES.length;
      return { json: { success: true, result: { devices, has_more: more, last_row_key: more ? String(start + pageSize) : undefined, total: DEVICES.length } } };
    }
    const spec = /^\/v1\.0\/iot-03\/devices\/([^/]+)\/specification$/.exec(request.path);
    if (spec) return SPECS[spec[1]] ? { json: { success: true, result: SPECS[spec[1]] } } : { json: { success: false, code: 1106, msg: 'permission deny' } };
    if (request.path === '/v1.0/iot-03/devices/status') {
      const ids = request.query.device_ids.split(',');
      state.statusBatches.push(ids);
      return { json: { success: true, result: ids.filter((id) => STATUS[id]).map((id) => ({ id, status: STATUS[id] })) } };
    }
    const command = /^\/v1\.0\/iot-03\/devices\/([^/]+)\/commands$/.exec(request.path);
    if (command && request.method === 'POST') {
      assert.match(String(headers['content-type']), /^application\/json/);
      state.commands.push({ id: command[1], commands: request.json.commands });
      return { json: { success: true, result: true } };
    }
    return { json: { success: false, code: 1108, msg: 'uri path invalid' } };
  });
  return { ...server, state };
}
