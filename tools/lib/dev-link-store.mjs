// What the app keeps with the user's account, for the link of `npm run dev`:
// the values of /v1/config and the device records of /v1/devices, in one JSON
// file on this computer. Keys, limits and errors are those of the app
// (lib/data/account_config.dart): a mini program sees only the keys under
// `oih.mp.<its id>:` and the records whose `plugin` is its id.
//
//   oih.device.<device id>                  a device record (STANDARD.md 4.4)
//   oih.mp.<plugin id>:c.<name>             a value of the mini program
//   oih.mp.<plugin id>:d.<device id>.<name> a value of the mini program for one device

import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export const DEVICE_PREFIX = 'oih.device.';
export const PLUGIN_PREFIX = 'oih.mp.';
export const MAX_KEY_LENGTH = 160;
/** One value, as the UTF-8 bytes of its JSON text. */
export const MAX_VALUE_BYTES = 32 * 1024;
/** Every key and value of one mini program. */
export const MAX_PLUGIN_BYTES = 256 * 1024;
/** A device record's `name`, in characters (code points), without the spaces around it. */
export const MAX_DEVICE_NAME = 64;
/** A device record's `hints`, as the UTF-8 bytes of their JSON text. */
export const MAX_HINTS_BYTES = 4 * 1024;

const PLUGIN_ID = /^[a-z0-9][a-z0-9_-]*(\.[a-z0-9][a-z0-9_-]*)+$/;
const DEVICE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}$/;

export const isPluginId = (id) => typeof id === 'string' && id.length <= 100 && PLUGIN_ID.test(id);
export const isDeviceId = (id) => typeof id === 'string' && DEVICE_ID.test(id);
export const isConfigName = (name) => typeof name === 'string' && NAME.test(name);

/** An answer of the link other than 2xx: the status and `{"error": message}`. */
export class LinkError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const bytesOf = (text) => Buffer.byteLength(text, 'utf8');
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function check(ok, what, value) {
  if (!ok) throw new LinkError(400, `invalid ${what}: ${value}`);
}

function bounded(key) {
  if (key.length > MAX_KEY_LENGTH) {
    throw new LinkError(400, `config key is longer than ${MAX_KEY_LENGTH} characters`);
  }
  return key;
}

/** The prefix of every key of one mini program. */
export function pluginRoot(pluginId) {
  check(isPluginId(pluginId), 'plugin id', pluginId);
  return `${PLUGIN_PREFIX}${pluginId}:`;
}

/** The prefix of the values one mini program keeps for one device. */
export function pluginDevicePrefix(pluginId, deviceId) {
  check(isDeviceId(deviceId), 'device id', deviceId);
  return `${pluginRoot(pluginId)}d.${deviceId}.`;
}

/** The key of a value: `c.<name>`, or `d.<device>.<name>` when `deviceId` is given. */
export function configKey(pluginId, name, deviceId) {
  check(isConfigName(name), 'config key', name);
  return bounded(
    deviceId == null
      ? `${pluginRoot(pluginId)}c.${name}`
      : `${pluginDevicePrefix(pluginId, deviceId)}${name}`,
  );
}

function configPrefix(pluginId, deviceId) {
  return deviceId == null ? `${pluginRoot(pluginId)}c.` : pluginDevicePrefix(pluginId, deviceId);
}

/** A new device id: 128 random bits in hexadecimal. */
export function newDeviceId() {
  return randomBytes(16).toString('hex');
}

/** The record stored under `key` as the link answers it, or null when it is not one (the app skips those). */
/**
 * The record stored under `key`, or null. Members this version does not know
 * (written by a newer app) are kept; `via` is there only when not empty.
 */
function recordOf(key, value) {
  if (!isObject(value)) return null;
  const { v, updated, id, plugin, name, gateway, room, hints, via, ...extra } = value;
  if (typeof id !== 'string' || typeof plugin !== 'string' || typeof name !== 'string') return null;
  if (!isDeviceId(id) || key !== `${DEVICE_PREFIX}${id}`) return null;
  return {
    ...extra,
    v: 1,
    updated: Number.isInteger(updated) ? updated : 0,
    id,
    plugin,
    name,
    gateway: typeof gateway === 'string' ? gateway : '',
    room: typeof room === 'string' ? room : '',
    hints: isObject(hints) ? hints : {},
    ...(typeof via === 'string' && via !== '' ? { via } : {}),
  };
}

/**
 * The members of a POST or PUT body of /v1/devices, checked for their types
 * only; `name` is required when `create`. Absent members are undefined,
 * unknown members are ignored.
 */
export function deviceFields(body, create) {
  if (!isObject(body)) throw new LinkError(400, 'body must be a JSON object');
  if ((create || Object.hasOwn(body, 'name')) && typeof body.name !== 'string') {
    throw new LinkError(400, '"name" must be a string');
  }
  if (Object.hasOwn(body, 'room') && typeof body.room !== 'string') {
    throw new LinkError(400, '"room" must be a string');
  }
  if (Object.hasOwn(body, 'hints') && !isObject(body.hints)) {
    throw new LinkError(400, '"hints" must be a JSON object');
  }
  return { name: body.name, room: body.room, hints: body.hints };
}

/** The name without the spaces around it: 1 to 64 characters (code points). */
function deviceName(name) {
  const trimmed = name.trim();
  if (trimmed === '') throw new LinkError(400, 'a device name must not be empty');
  if ([...trimmed].length > MAX_DEVICE_NAME) {
    throw new LinkError(413, `a device name has at most ${MAX_DEVICE_NAME} characters`);
  }
  return trimmed;
}

function deviceHints(hints) {
  if (bytesOf(JSON.stringify(hints)) > MAX_HINTS_BYTES) {
    throw new LinkError(413, `hints are larger than ${MAX_HINTS_BYTES} bytes`);
  }
  return hints;
}

/**
 * The account of the development tools: a JSON file `{ "v": 1, "entries":
 * { key: value } }` that is read before and written after every change, so
 * that it can be inspected and edited by hand between runs.
 */
export class DevAccountStore {
  #file;
  #queue = Promise.resolve();
  #now;

  constructor(file, { now = Date.now } = {}) {
    this.#file = file;
    this.#now = now;
  }

  get file() {
    return this.#file;
  }

  async #read() {
    let text;
    try {
      text = await readFile(this.#file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    }
    try {
      const decoded = JSON.parse(text);
      return isObject(decoded?.entries) ? decoded.entries : {};
    } catch {
      throw new LinkError(502, `${this.#file} is not valid JSON; fix or remove it`);
    }
  }

  async #write(entries) {
    await mkdir(dirname(this.#file), { recursive: true });
    const staging = `${this.#file}.${process.pid}.tmp`;
    await writeFile(staging, `${JSON.stringify({ v: 1, entries }, null, 2)}\n`);
    await rename(staging, this.#file);
  }

  /** Runs `action(entries)` after the earlier ones; writes when it returns `{ write: true }`. */
  #serial(action) {
    const result = this.#queue.then(async () => {
      const entries = await this.#read();
      const { write = false, value } = (await action(entries)) ?? {};
      if (write) await this.#write(entries);
      return value;
    });
    this.#queue = result.catch(() => {});
    return result;
  }

  /** `{ ...fields, v: 1, updated }`, later than what was there before. */
  #stamp(entries, key, fields) {
    const previous = entries[key]?.updated;
    const floor = Number.isInteger(previous) ? previous : 0;
    return { ...fields, v: 1, updated: Math.max(this.#now(), floor + 1) };
  }

  // ------------------------------------------------------------ /v1/config

  /** `{ name: value }` of the mini program, or of one device when `deviceId` is given. */
  configAll(pluginId, deviceId) {
    return this.#serial((entries) => {
      const prefix = configPrefix(pluginId, deviceId);
      const values = {};
      for (const [key, stored] of Object.entries(entries)) {
        if (key.startsWith(prefix) && isObject(stored)) {
          values[key.slice(prefix.length)] = stored.value ?? null;
        }
      }
      return { value: values };
    });
  }

  /** `{ found, value }` of one name. */
  async configGet(pluginId, name, deviceId) {
    const values = await this.configAll(pluginId, deviceId);
    configKey(pluginId, name, deviceId);
    return Object.hasOwn(values, name) ? { found: true, value: values[name] } : { found: false };
  }

  configSet(pluginId, name, value, deviceId) {
    const key = configKey(pluginId, name, deviceId);
    return this.#serial((entries) => {
      const stored = this.#stamp(entries, key, { value });
      const text = JSON.stringify(stored);
      if (bytesOf(text) > MAX_VALUE_BYTES) {
        throw new LinkError(413, `config value is larger than ${MAX_VALUE_BYTES} bytes`);
      }
      const root = pluginRoot(pluginId);
      let total = bytesOf(key) + bytesOf(text);
      for (const [other, otherValue] of Object.entries(entries)) {
        if (other !== key && other.startsWith(root)) {
          total += bytesOf(other) + bytesOf(JSON.stringify(otherValue));
        }
      }
      if (total > MAX_PLUGIN_BYTES) {
        throw new LinkError(507, `config under ${root} would exceed ${MAX_PLUGIN_BYTES} bytes`);
      }
      entries[key] = stored;
      return { write: true };
    });
  }

  configRemove(pluginId, name, deviceId) {
    const key = configKey(pluginId, name, deviceId);
    return this.#serial((entries) => {
      if (!Object.hasOwn(entries, key)) return {};
      delete entries[key];
      return { write: true };
    });
  }

  // ----------------------------------------------------------- /v1/devices

  /** The records of one mini program, sorted by name. */
  devicesList(pluginId) {
    return this.#serial((entries) => {
      const records = [];
      for (const [key, stored] of Object.entries(entries)) {
        if (!key.startsWith(DEVICE_PREFIX)) continue;
        const record = recordOf(key, stored);
        if (record && record.plugin === pluginId) records.push(record);
      }
      records.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      return { value: records };
    });
  }

  #find(entries, pluginId, id) {
    if (!isDeviceId(id)) return null;
    const key = `${DEVICE_PREFIX}${id}`;
    const record = recordOf(key, entries[key]);
    return record && record.plugin === pluginId ? record : null;
  }

  /**
   * Writes `record` (its `updated` is the one it had, 0 for a new one). All
   * records of the mini program, keys and values, stay within 256 KiB,
   * counted apart from its values.
   */
  #put(entries, record) {
    const key = `${DEVICE_PREFIX}${record.id}`;
    const { v, updated, ...members } = record;
    const { plugin } = members;
    let total = bytesOf(key) + bytesOf(JSON.stringify({ v: 1, updated, ...members }));
    for (const [other, value] of Object.entries(entries)) {
      if (other === key || !other.startsWith(DEVICE_PREFIX) || !isObject(value) || value.plugin !== plugin) continue;
      total += bytesOf(other) + bytesOf(JSON.stringify(value));
    }
    if (total > MAX_PLUGIN_BYTES) {
      throw new LinkError(507, `device records of ${plugin} would exceed ${MAX_PLUGIN_BYTES} bytes`);
    }
    const stored = this.#stamp(entries, key, members);
    if (bytesOf(JSON.stringify(stored)) > MAX_VALUE_BYTES) {
      throw new LinkError(413, `config value is larger than ${MAX_VALUE_BYTES} bytes`);
    }
    entries[key] = stored;
    return recordOf(key, stored);
  }

  devicesGet(pluginId, id) {
    return this.#serial((entries) => {
      const record = this.#find(entries, pluginId, id);
      if (!record) throw new LinkError(404, 'no such device');
      return { value: record };
    });
  }

  /**
   * Adds a record for `pluginId` reached through `gateway` ('' on the local
   * network), or through the internet when `cloud` (gateway '', via "cloud").
   */
  devicesAdd(pluginId, gateway, body, { cloud = false } = {}) {
    const fields = deviceFields(body, true);
    pluginRoot(pluginId);
    return this.#serial((entries) => {
      let id = newDeviceId();
      while (Object.hasOwn(entries, `${DEVICE_PREFIX}${id}`)) id = newDeviceId();
      const record = {
        updated: 0,
        id,
        plugin: pluginId,
        name: deviceName(fields.name),
        gateway: cloud ? '' : gateway,
        room: (fields.room ?? '').trim(),
        hints: deviceHints(fields.hints ?? {}),
        ...(cloud ? { via: 'cloud' } : {}),
      };
      return { write: true, value: this.#put(entries, record) };
    });
  }

  /** Replaces the members of `body` that are present; with none it changes nothing. */
  devicesUpdate(pluginId, id, body) {
    const fields = deviceFields(body, false);
    return this.#serial((entries) => {
      const current = this.#find(entries, pluginId, id);
      if (!current) throw new LinkError(404, 'no such device');
      if (fields.name === undefined && fields.room === undefined && fields.hints === undefined) {
        return { value: current };
      }
      const next = {
        ...current,
        name: fields.name === undefined ? current.name : deviceName(fields.name),
        room: fields.room === undefined ? current.room : fields.room.trim(),
        hints: fields.hints === undefined ? current.hints : deviceHints(fields.hints),
      };
      return { write: true, value: this.#put(entries, next) };
    });
  }

  /** Removes the record and every value the mini program kept for the device. */
  devicesRemove(pluginId, id) {
    return this.#serial((entries) => {
      if (!this.#find(entries, pluginId, id)) throw new LinkError(404, 'no such device');
      delete entries[`${DEVICE_PREFIX}${id}`];
      const prefix = pluginDevicePrefix(pluginId, id);
      for (const key of Object.keys(entries)) {
        if (key.startsWith(prefix)) delete entries[key];
      }
      return { write: true };
    });
  }
}
