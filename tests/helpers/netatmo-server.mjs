// A local stand-in for api.netatmo.com, for the tests of libs/protocols/netatmo
// and the Netatmo page: the token endpoint (authorization code with PKCE,
// refresh tokens that change on every refresh), the Energy endpoints of one
// home, the Weather endpoint of one station, the Home Coach endpoint, the
// security events and camera pictures, with Netatmo's error shape (HTTP 403
// and code 3 for an expired access token).

import { createHash } from 'node:crypto';

import { cloudServer } from './cloud-link.mjs';

export const HOST = 'api.netatmo.com';
export const CLIENT_ID = 'my-netatmo-app';
export const CLIENT_SECRET = 'my-netatmo-secret';
export const REDIRECT = 'http://127.0.0.1:8765/netatmo';

export const HOMES = [
  {
    id: 'home1',
    name: 'Flat',
    rooms: [
      { id: 'r1', name: 'Living room', type: 'livingroom', module_ids: ['therm1'] },
      { id: 'r2', name: 'Bedroom', type: 'bedroom', module_ids: ['valve1', 'valve2'] },
      { id: 'r3', name: 'Hall', type: 'corridor', module_ids: [] },
    ],
    modules: [
      { id: 'relay1', type: 'NAPlug', name: 'Relay', modules_bridged: ['therm1'] },
      { id: 'therm1', type: 'NATherm1', name: 'Thermostat', room_id: 'r1', bridge: 'relay1' },
      { id: 'valve1', type: 'NRV', name: 'Valve 1', room_id: 'r2', bridge: 'relay1' },
      { id: 'valve2', type: 'NRV', name: 'Valve 2', room_id: 'r2', bridge: 'relay1' },
      { id: 'cam1', type: 'NACamera', name: 'Welcome' },
      { id: 'noc1', type: 'NOC', name: 'Presence' },
      { id: 'bell1', type: 'NDB', name: 'Doorbell' },
      { id: 'tag1', type: 'NACamDoorTag', name: 'Front door' },
      { id: 'siren1', type: 'NIS', name: 'Siren' },
      { id: 'smoke1', type: 'NSD', name: 'Smoke alarm' },
      { id: 'co1', type: 'NCO', name: 'CO alarm' },
      { id: 'dim1', type: 'NLF', name: 'Dimmer', bridge: 'relay1' },
      { id: 'plug1', type: 'NLP', name: 'Plug', bridge: 'relay1' },
      { id: 'blind1', type: 'NLV', name: 'Blind', bridge: 'relay1' },
      { id: 'fan1', type: 'NLLF', name: 'Fan', bridge: 'relay1' },
    ],
  },
];

/** The security and control modules of the stand-in's home status. */
export function moduleStatus() {
  return [
    { id: 'cam1', type: 'NACamera', monitoring: true, alim_status: 2, vpn_url: 'https://prodvpn-eu-2.netatmo.net/cam1', is_local: false },
    { id: 'noc1', type: 'NOC', monitoring: false, alim_status: 2, floodlight: 'auto', vpn_url: 'https://prodvpn-eu-2.netatmo.net/noc1', is_local: true, local_url: 'https://prodvpn-eu-2.netatmo.net/noc1/local' },
    // A restricted token: the doorbell reports no vpn address, so its picture comes from events.
    { id: 'bell1', type: 'NDB', alim_status: 2 },
    { id: 'tag1', type: 'NACamDoorTag', status: 'closed', battery_percent: 64 },
    { id: 'siren1', type: 'NIS', status: 'no_sound' },
    { id: 'smoke1', type: 'NSD' },
    { id: 'co1', type: 'NCO' },
    { id: 'dim1', type: 'NLF', on: false, brightness: 0, reachable: true },
    { id: 'plug1', type: 'NLP', on: true, reachable: true },
    { id: 'blind1', type: 'NLV', current_position: 40, reachable: true },
    { id: 'fan1', type: 'NLLF', fan_speed: 1, reachable: true },
  ];
}

export const EVENTS = [
  { id: 'e1', type: 'movement', time: 1765000100, module_id: 'cam1', message: 'Motion detected', snapshot: { url: 'https://prodvpn-eu-2.netatmo.net/events/e1.jpg' } },
  { id: 'e2', type: 'outdoor', time: 1765000200, module_id: 'noc1', subevents: [{ type: 'human', time: 1765000200, message: 'Person seen', snapshot: { id: 'shot2', key: 'k2' } }] },
  { id: 'e6', type: 'person', time: 1765000150, module_id: 'bell1', snapshot: { id: 'shot6', key: 'k6' }, message: 'Someone rang' },
  { id: 'e3', type: 'smoke', time: 1765000300, module_id: 'smoke1', sub_type: 1, message: 'Smoke detected' },
  { id: 'e4', type: 'co_detected', time: 1765000400, module_id: 'co1', sub_type: 2, message: 'Carbon monoxide alarm' },
];

export const COACHES = [
  {
    _id: 'coach1',
    type: 'NHC',
    name: 'Air',
    home_name: 'Flat',
    reachable: true,
    dashboard_data: { time_utc: 1765000000, temperature: 22.1, co2: 740, humidity: 48, noise: 35, pressure: 1015, health_idx: 1 },
  },
];

/** A tiny JPEG the stand-in serves for every picture. */
export const PICTURE = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);

/** The status the stand-in starts from; setpoints and modes change it. */
export function homeStatus() {
  return {
    id: 'home1',
    rooms: [
      { id: 'r1', reachable: true, therm_measured_temperature: 19.5, therm_setpoint_temperature: 20, therm_setpoint_mode: 'schedule', heating_power_request: 0 },
      { id: 'r2', reachable: true, therm_measured_temperature: 17, therm_setpoint_temperature: 18, therm_setpoint_mode: 'schedule', heating_power_request: 40 },
    ],
    modules: [{ id: 'relay1', type: 'NAPlug' }, { id: 'therm1', type: 'NATherm1', reachable: true, boiler_status: false }, { id: 'valve1', type: 'NRV', reachable: true }, { id: 'valve2', type: 'NRV', reachable: true }].concat(moduleStatus()),
  };
}

export const STATIONS = [
  {
    _id: '70:ee:50:00:00:14',
    station_name: 'Weather',
    home_name: 'Flat',
    type: 'NAMain',
    data_type: ['Temperature', 'CO2', 'Humidity', 'Noise', 'Pressure'],
    dashboard_data: { time_utc: 1765000000, Temperature: 21.3, CO2: 612, Humidity: 45, Noise: 38, Pressure: 1012.4, AbsolutePressure: 1003.1 },
    modules: [
      {
        _id: '02:00:00:00:00:14',
        module_name: 'Outdoor',
        type: 'NAModule1',
        battery_percent: 76,
        reachable: true,
        data_type: ['Temperature', 'Humidity'],
        dashboard_data: { time_utc: 1765000000, Temperature: 3.2, Humidity: 81 },
      },
      {
        _id: '05:00:00:00:00:14',
        module_name: 'Rain',
        type: 'NAModule3',
        battery_percent: 50,
        reachable: false,
        data_type: ['Rain'],
      },
    ],
  },
];

const OK = (body) => ({ json: { body, status: 'ok', time_server: 1765000000 } });
const FAIL = (status, code, message) => ({ status, json: { error: { code, message } } });

/**
 * `options`: `expired` (the first access token answers code 3), `homes`
 * (overrides HOMES), `noStations` (code 13 for getstationsdata),
 * `redirect` (the redirect URI registered for the app, default REDIRECT). Returns
 * { port, requests, state } with state { codes (code → challenge),
 * access, refresh, issued, refreshes, setpoints, modes, status }.
 */
export async function netatmoServer(t, options = {}) {
  const state = {
    codes: new Map(),
    access: new Set(),
    refresh: new Set(),
    issued: 0,
    refreshes: 0,
    setpoints: [],
    modes: [],
    changes: [],
    pictures: [],
    status: homeStatus(),
    events: EVENTS.map((event) => ({ ...event })),
  };
  const issue = () => {
    state.issued += 1;
    const access = `access-${state.issued}`;
    const refresh = `refresh-${state.issued}`;
    state.access.add(access);
    state.refresh.add(refresh);
    return { access_token: access, refresh_token: refresh, expires_in: 10800, expire_in: 10800, scope: ['read_station', 'read_thermostat', 'write_thermostat'] };
  };
  const server = await cloudServer(t, (request) => {
    if (request.path === '/oauth2/token') {
      const form = request.form ?? {};
      if (form.client_id !== CLIENT_ID || form.client_secret !== CLIENT_SECRET) return { status: 400, json: { error: 'invalid_client' } };
      if (form.grant_type === 'authorization_code') {
        const challenge = state.codes.get(form.code);
        if (!challenge || form.redirect_uri !== (options.redirect ?? REDIRECT)) return { status: 400, json: { error: 'invalid_grant' } };
        if (createHash('sha256').update(form.code_verifier ?? '').digest('base64url') !== challenge) return { status: 400, json: { error: 'invalid_grant' } };
        state.codes.delete(form.code);
        return { json: issue() };
      }
      if (form.grant_type === 'refresh_token') {
        if (!state.refresh.has(form.refresh_token)) return { status: 400, json: { error: 'invalid_grant' } };
        state.refresh.delete(form.refresh_token);
        state.refreshes += 1;
        return { json: issue() };
      }
      return { status: 400, json: { error: 'unsupported_grant_type' } };
    }
    const bearer = String(request.headers.authorization ?? '').replace(/^Bearer /, '');
    if (!state.access.has(bearer)) return FAIL(403, 2, 'Invalid access token');
    if (options.expired && bearer === 'access-1') return FAIL(403, 3, 'Access token expired');
    const params = request.method === 'GET' ? request.query : (request.form ?? {});
    switch (`${request.method} ${request.path}`) {
      case 'GET /api/homesdata':
        return OK({ homes: options.homes ?? HOMES, user: { email: 'me@example.com' } });
      case 'GET /api/homestatus':
        if (params.home_id !== 'home1') return FAIL(400, 9, 'Device not found');
        return OK({ home: state.status });
      case 'POST /api/setroomthermpoint': {
        const room = state.status.rooms.find((item) => item.id === params.room_id);
        if (params.home_id !== 'home1' || !room) return FAIL(400, 21, 'Invalid argument');
        state.setpoints.push(params);
        room.therm_setpoint_mode = params.mode;
        if (params.temp !== undefined) room.therm_setpoint_temperature = Number(params.temp);
        return OK({});
      }
      case 'POST /api/setthermmode':
        if (params.home_id !== 'home1' || !['schedule', 'away', 'hg'].includes(params.mode)) return FAIL(400, 21, 'Invalid argument');
        state.modes.push(params);
        state.status.rooms.forEach((room) => {
          room.therm_setpoint_mode = params.mode;
          room.therm_setpoint_temperature = params.mode === 'away' ? 12 : params.mode === 'hg' ? 7 : 20;
        });
        return OK({});
      case 'POST /api/setstate': {
        const home = request.json?.home;
        if (!home || home.id !== 'home1' || !Array.isArray(home.modules)) return FAIL(400, 21, 'Invalid argument');
        for (const change of home.modules) {
          const module = state.status.modules.find((item) => item.id === change.id);
          if (!module) return FAIL(400, 21, 'Invalid argument');
          state.changes.push(change);
          for (const [key, value] of Object.entries(change)) if (key !== 'id' && key !== 'bridge') module[key] = value;
          if (change.brightness !== undefined) module.on = Number(change.brightness) > 0;
          if (change.fan_speed !== undefined) module.fan_speed = Number(change.fan_speed);
          if (change.target_position !== undefined && change.target_position >= 0) module.current_position = change.target_position;
        }
        return OK({});
      }
      case 'GET /api/getstationsdata':
        if (options.noStations) return FAIL(403, 13, 'Application does not have the good scope rights');
        return OK({ devices: params.device_id ? STATIONS.filter((station) => station._id === params.device_id) : STATIONS });
      case 'GET /api/gethomecoachsdata':
        if (options.noCoaches) return FAIL(403, 13, 'Application does not have the good scope rights');
        return OK({ devices: params.device_id ? COACHES.filter((coach) => coach._id === params.device_id) : COACHES });
      case 'GET /api/getevents':
        if (params.home_id !== 'home1') return FAIL(400, 9, 'Device not found');
        return OK({ home: { id: 'home1', events: params.device_id ? state.events.filter((event) => event.module_id === params.device_id) : state.events } });
      case 'GET /api/getcamerapicture':
        state.pictures.push(params);
        if (!params.image_id || !params.key) return FAIL(400, 10, 'Missing parameter');
        return { body: PICTURE, headers: { 'content-type': 'image/jpeg' } };
      default:
        if (request.path.startsWith('/cam') || request.path.startsWith('/noc') || request.path.startsWith('/bell') || request.path.startsWith('/events')) {
          state.pictures.push(Object.keys(request.query ?? {}).length > 0 ? { path: request.path, query: request.query } : request.path);
          return { body: PICTURE, headers: { 'content-type': 'image/jpeg' } };
        }
        return FAIL(404, 404, 'Not found');
    }
  });
  return { ...server, state };
}

/**
 * link.authorize standing in for the browser: records the request and,
 * like Netatmo after the user agreed, registers a code for the PKCE
 * challenge and comes back to the redirect with it (or with `error`).
 * With `listening` false wait() resolves with null, as when the app could
 * not listen on the redirect address.
 */
export function netatmoBrowser(server, { listening = true, error = null } = {}) {
  const asked = [];
  const addresses = [];
  let cancelled = 0;
  let codes = 0;
  const landing = (options) => {
    const url = new URL(options.url);
    const state = url.searchParams.get('state');
    const redirect = url.searchParams.get('redirect_uri');
    if (error) return `${redirect}?error=${error}&state=${state}`;
    codes += 1;
    const code = `code-${codes}`;
    server.state.codes.set(code, url.searchParams.get('code_challenge'));
    return `${redirect}?code=${code}&state=${state}`;
  };
  const authorize = (options) => {
    asked.push(options);
    const address = landing(options);
    addresses.push(address);
    return { id: `login-${asked.length}`, listening, wait: async () => (listening ? address : null), cancel: async () => void (cancelled += 1) };
  };
  return { asked, addresses, authorize, cancelled: () => cancelled };
}
