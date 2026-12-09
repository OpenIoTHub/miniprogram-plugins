// A local stand-in for api.netatmo.com, for the tests of libs/protocols/netatmo
// and the Netatmo page: the token endpoint (authorization code with PKCE,
// refresh tokens that change on every refresh), the Energy endpoints of one
// home and the Weather endpoint of one station, with Netatmo's error shape
// (HTTP 403 and code 3 for an expired access token).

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
    ],
  },
];

/** The status the stand-in starts from; setpoints and modes change it. */
export function homeStatus() {
  return {
    id: 'home1',
    rooms: [
      { id: 'r1', reachable: true, therm_measured_temperature: 19.5, therm_setpoint_temperature: 20, therm_setpoint_mode: 'schedule', heating_power_request: 0 },
      { id: 'r2', reachable: true, therm_measured_temperature: 17, therm_setpoint_temperature: 18, therm_setpoint_mode: 'schedule', heating_power_request: 40 },
    ],
    modules: [
      { id: 'relay1', type: 'NAPlug' },
      { id: 'therm1', type: 'NATherm1', reachable: true, boiler_status: false },
      { id: 'valve1', type: 'NRV', reachable: true },
      { id: 'valve2', type: 'NRV', reachable: true },
    ],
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
    status: homeStatus(),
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
      case 'GET /api/getstationsdata':
        if (options.noStations) return FAIL(403, 13, 'Application does not have the good scope rights');
        return OK({ devices: params.device_id ? STATIONS.filter((station) => station._id === params.device_id) : STATIONS });
      default:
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
