// A Home Assistant integration as the start of a mini program: its
// manifest.json turned into the declaration's discovery rules, name, category
// and link channels, and an UPSTREAM.md that names the Home Assistant commit
// and the libraries the integration pins. No code of Home Assistant is copied.
//
// Matchers of the manifest and the rules of the standard (STANDARD.md 3.2):
//
//   zeroconf   [type | {type, name?, properties?}]  match.zeroconf {type, name?, txt?}
//   ssdp       [{st?, manufacturer?, deviceType?, …}] match.ssdp, same member names
//   bluetooth  [{local_name?, service_uuid?, …}]      match.ble {localName?, serviceUuid?, …}
//   usb        [{vid, pid, description?, …}]          match.serial {vid, pid, description?, manufacturer?}
//   dhcp, mqtt, homekit                               not rules; listed in UPSTREAM.md

import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

import { declarationSchema } from './standard.mjs';

const MATCH = declarationSchema.properties.match.properties;
const DEFS = declarationSchema.$defs;
const MDNS_TYPE = new RegExp(DEFS.mdnsType.pattern);
const TXT_KEY = new RegExp(DEFS.txtKey.pattern);
const UUID = new RegExp(DEFS.uuid.pattern);
const GLOB_MAX = DEFS.glob.maxLength;
const SSDP_MEMBERS = Object.keys(MATCH.ssdp.items.properties);
const MAX_RULES = {
  zeroconf: MATCH.zeroconf.maxItems,
  ssdp: MATCH.ssdp.maxItems,
  ble: MATCH.ble.maxItems,
  serial: MATCH.serial.maxItems,
};
const MAX_TXT = MATCH.zeroconf.items.properties.txt.maxProperties;

/** The channels of permissions.network, in the order of the standard. */
const CHANNELS = declarationSchema.properties.permissions.properties.network.items.enum;

/** Zeroconf members Home Assistant moved into `properties` (homeassistant/loader.py). */
const MOVED_ZEROCONF_PROPS = ['macaddress', 'model', 'manufacturer'];

/** Code that sends a UDP broadcast: the integration probably discovers devices with one. */
const BROADCAST_CODE = /async_get_ipv4_broadcast_addresses|255\.255\.255\.255|<broadcast>|SO_BROADCAST|broadcast_addr/i;

const LOCAL_IOT = new Set(['local_push', 'local_polling']);

/** Top-level Home Assistant categories of services and helpers; all others are devices. */
const SERVICE_CATEGORIES = new Set([
  'ai_voice',
  'finance',
  'local_services',
  'messaging_notifications',
  'news_social_media',
  'productivity_information',
  'weather_alerts',
]);
const TOOL_CATEGORIES = new Set(['helpers']);

export const HA_REPOSITORY = 'https://github.com/home-assistant/core';

/** Markdown code: notes go into UPSTREAM.md, where `_` and `*` would turn into emphasis. */
const code = (value) => `\`${String(value).replaceAll('`', "'")}\``;

// ---------------------------------------------------------------- reading

/**
 * Finds `<domain>/manifest.json` under a Home Assistant checkout: the
 * repository root, its `homeassistant/` or its `homeassistant/components/`.
 * Returns `{ root, directory }` or null.
 */
export function locateIntegration(ha, domain) {
  const given = resolve(ha);
  const candidates = [
    { root: given, directory: join(given, 'homeassistant', 'components', domain) },
    { root: dirname(given), directory: join(given, 'components', domain) },
    { root: dirname(dirname(given)), directory: join(given, domain) },
  ];
  return candidates.find(({ directory }) => existsSync(join(directory, 'manifest.json'))) ?? null;
}

const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/** The commit HEAD of the git repository at `root` names, from `.git` alone; null when unknown. */
export async function gitRevision(root) {
  let gitDir = join(root, '.git');
  try {
    if (!(await stat(gitDir)).isDirectory()) {
      const pointer = /^gitdir:\s*(.+)$/m.exec(await readFile(gitDir, 'utf8'));
      if (!pointer) return null;
      gitDir = resolve(root, pointer[1].trim());
    }
    const head = (await readFile(join(gitDir, 'HEAD'), 'utf8')).trim();
    if (COMMIT.test(head)) return head;
    const ref = /^ref:\s*(\S+)$/.exec(head)?.[1];
    if (!ref) return null;
    const directories = [gitDir];
    try {
      directories.push(resolve(gitDir, (await readFile(join(gitDir, 'commondir'), 'utf8')).trim()));
    } catch {
      // not a worktree
    }
    for (const directory of directories) {
      try {
        const value = (await readFile(join(directory, ref), 'utf8')).trim();
        if (COMMIT.test(value)) return value;
      } catch {
        // the ref is packed
      }
      try {
        for (const line of (await readFile(join(directory, 'packed-refs'), 'utf8')).split('\n')) {
          const [commit, name] = line.trim().split(' ');
          if (name === ref && COMMIT.test(commit)) return commit;
        }
      } catch {
        // no packed refs
      }
    }
  } catch {
    // not a git checkout
  }
  return null;
}

/** The Python files of the integration that send a UDP broadcast, relative to its directory. */
export async function broadcastSources(directory) {
  const found = [];
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.py')) continue;
    const path = join(entry.parentPath ?? entry.path, entry.name);
    if (BROADCAST_CODE.test(await readFile(path, 'utf8'))) found.push(path.slice(directory.length + 1));
  }
  return found.sort();
}

/** The entry of `domain` in docs/ha-device-classes.json of the OpenIoTHub repository, or null. */
export async function classOf(file, domain) {
  const classes = JSON.parse(await readFile(file, 'utf8'));
  return (classes.integrations ?? []).find((item) => item.domain === domain) ?? null;
}

// ------------------------------------------------------------- converting

/**
 * An fnmatch pattern of Home Assistant as a glob of the standard, where only
 * `*` is special. `?` and character classes become `*` (the rule matches
 * more), a class of one character is that character. `exact` tells whether
 * nothing was widened.
 */
export function fnmatchToGlob(pattern) {
  let glob = '';
  let exact = true;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '?') {
      glob += '*';
      exact = false;
    } else if (c === '[') {
      let j = i + 1;
      if (pattern[j] === '!') j++;
      if (pattern[j] === ']') j++;
      while (j < pattern.length && pattern[j] !== ']') j++;
      if (j >= pattern.length) {
        glob += '[';
        continue;
      }
      const inside = pattern.slice(i + 1, j);
      if (inside.length === 1 && inside !== '!') {
        glob += inside;
      } else {
        glob += '*';
        exact = false;
      }
      i = j;
    } else {
      glob += c;
    }
  }
  return { glob: glob.replace(/\*+/g, '*'), exact };
}

/** `name`, `extras`, `operator`, `version` of a line of `requirements`; `name` is null for a URL. */
export function parseRequirement(text) {
  const match = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(\[[^\]]*\])?\s*(?:(===|==|~=|>=|<=|!=|>|<)\s*([^;,\s]+))?/.exec(text);
  if (!match || /^[a-z+]+:\/\//i.test(text.trim())) {
    return { name: null, extras: '', operator: '', version: '', text };
  }
  return { name: match[1], extras: match[2] ?? '', operator: match[3] ?? '', version: match[4] ?? '', text };
}

const hex = (bytes) => bytes.map((byte) => (byte & 0xff).toString(16).padStart(2, '0')).join('');
const unique = (rules) => [...new Map(rules.map((rule) => [JSON.stringify(rule), rule])).values()];

/** A glob for a rule member, or null (with a note) when it cannot be one. */
function globOf(value, where, notes) {
  const { glob, exact } = fnmatchToGlob(String(value));
  if (glob === '' || glob.length > GLOB_MAX) {
    notes.skipped.push(`${where}: ${code(value)} is not a pattern the standard can hold`);
    return null;
  }
  if (!exact) {
    notes.changed.push(`${where}: ${code(value)} became ${code(glob)} (only \`*\` is a wildcard in the standard)`);
  }
  return glob;
}

function zeroconfRules(entries, notes) {
  const rules = [];
  for (const entry of entries) {
    const item = typeof entry === 'string' ? { type: entry } : (entry ?? {});
    const type = String(item.type ?? '').replace(/\.local\.?$/, '');
    if (!MDNS_TYPE.test(type)) {
      notes.skipped.push(`zeroconf ${code(item.type)}: an mDNS type of the standard has letters, digits and "-" only`);
      continue;
    }
    const rule = { type };
    if (item.name) {
      const name = globOf(item.name, `zeroconf ${code(type)} name`, notes);
      if (name === null) continue;
      rule.name = name;
    }
    const properties = { ...(item.properties ?? {}) };
    for (const moved of MOVED_ZEROCONF_PROPS) {
      if (item[moved]) properties[moved] = String(item[moved]).toLowerCase();
    }
    const txt = {};
    let complete = true;
    for (const [key, value] of Object.entries(properties)) {
      const lower = key.toLowerCase();
      if (!TXT_KEY.test(lower) || Object.keys(txt).length >= MAX_TXT) {
        notes.changed.push(`zeroconf ${code(type)}: the TXT condition ${code(`${key}=${value}`)} was left out`);
        continue;
      }
      const glob = globOf(value, `zeroconf ${code(type)} TXT ${code(key)}`, notes);
      if (glob === null) complete = false;
      else txt[lower] = glob;
    }
    if (!complete) continue;
    if (Object.keys(txt).length > 0) rule.txt = txt;
    rules.push(rule);
  }
  return rules;
}

function ssdpRules(entries, notes) {
  const rules = [];
  for (const entry of entries) {
    const rule = {};
    const dropped = [];
    for (const [key, value] of Object.entries(entry ?? {})) {
      if (SSDP_MEMBERS.includes(key) && typeof value === 'string' && value !== '' && value.length <= GLOB_MAX) {
        rule[key] = value;
      } else {
        dropped.push(`${key}=${value}`);
      }
    }
    const shown = code(JSON.stringify(entry));
    if (Object.keys(rule).length === 0) {
      notes.skipped.push(`ssdp ${shown}: no member the standard has`);
      continue;
    }
    if (dropped.length > 0) {
      notes.changed.push(`ssdp ${shown}: ${dropped.map(code).join(', ')} left out, the rule matches more`);
    }
    if (Object.values(rule).some((value) => value.includes('*'))) {
      notes.changed.push(`ssdp ${shown}: Home Assistant compares exactly, the standard reads \`*\` as a wildcard`);
    }
    rules.push(rule);
  }
  return rules;
}

function bleRules(entries, notes) {
  const rules = [];
  for (const entry of entries) {
    const shown = code(JSON.stringify(entry));
    const rule = {};
    if (entry.local_name) {
      const name = globOf(entry.local_name, 'bluetooth local_name', notes);
      if (name === null) continue;
      rule.localName = name;
    }
    let usable = true;
    for (const [from, to] of [
      ['service_uuid', 'serviceUuid'],
      ['service_data_uuid', 'serviceDataUuid'],
    ]) {
      if (entry[from] === undefined) continue;
      const uuid = String(entry[from]).toLowerCase();
      if (UUID.test(uuid)) rule[to] = uuid;
      else usable = false;
    }
    if (Number.isInteger(entry.manufacturer_id)) rule.manufacturerId = entry.manufacturer_id;
    if (Array.isArray(entry.manufacturer_data_start) && entry.manufacturer_data_start.length > 0) {
      rule.manufacturerData = hex(entry.manufacturer_data_start);
    }
    if (!usable || Object.keys(rule).length === 0) {
      notes.skipped.push(`bluetooth ${shown}: not a rule the standard can hold`);
      continue;
    }
    // Home Assistant matches only connectable advertisements unless the matcher says false.
    if (entry.connectable !== false) rule.connectable = true;
    rules.push(rule);
  }
  return rules;
}

const USB_ID = /^[0-9A-Fa-f]{4}$/;

function serialRules(entries, notes) {
  const rules = [];
  for (const entry of entries) {
    const shown = code(JSON.stringify(entry));
    if (!USB_ID.test(entry.vid ?? '') || !USB_ID.test(entry.pid ?? '')) {
      notes.skipped.push(`usb ${shown}: a rule of the standard needs both vid and pid`);
      continue;
    }
    const rule = { vid: entry.vid.toLowerCase(), pid: entry.pid.toLowerCase() };
    let usable = true;
    for (const member of ['manufacturer', 'description']) {
      if (!entry[member]) continue;
      const glob = globOf(entry[member], `usb ${code(`${entry.vid}:${entry.pid}`)} ${member}`, notes);
      if (glob === null) usable = false;
      else rule[member] = glob;
    }
    if (!usable) continue;
    if (entry.serial_number) {
      notes.changed.push(`usb ${shown}: serial_number left out, the rule matches more`);
    }
    rules.push(rule);
  }
  return rules;
}

/** Keeps at most `max` rules; the others are named in the notes. */
function capped(kind, rules, max, notes) {
  const kept = unique(rules);
  if (kept.length <= max) return kept;
  notes.changed.push(
    `\`match.${kind}\`: ${kept.length} rules, the standard allows ${max}; these were left out: ` +
      kept
        .slice(max)
        .map((rule) => code(JSON.stringify(rule)))
        .join(', '),
  );
  return kept.slice(0, max);
}

/**
 * The discovery rules of a manifest: `{ match, notes }` where `match` holds
 * `zeroconf`, `ssdp`, `ble` and `serial` when the manifest has them and
 * `notes` is `{ changed: [], skipped: [] }`: matchers that were widened or
 * shortened, and matchers the standard cannot express.
 */
export function discoveryRules(manifest) {
  const notes = { changed: [], skipped: [] };
  const match = {};
  const add = (kind, rules) => {
    const kept = capped(kind, rules, MAX_RULES[kind], notes);
    if (kept.length > 0) match[kind] = kept;
  };
  add('zeroconf', zeroconfRules(manifest.zeroconf ?? [], notes));
  add('ssdp', ssdpRules(manifest.ssdp ?? [], notes));
  add('ble', bleRules(manifest.bluetooth ?? [], notes));
  add('serial', serialRules(manifest.usb ?? [], notes));
  return { match, notes };
}

/** The category of the standard: device, service or tool. */
export function categoryOf(manifest) {
  const tops = (manifest.categories ?? []).map((category) => String(category).split('.')[0]);
  if (tops.some((top) => !SERVICE_CATEGORIES.has(top) && !TOOL_CATEGORIES.has(top))) return 'device';
  if (tops.some((top) => SERVICE_CATEGORIES.has(top))) return 'service';
  if (tops.some((top) => TOOL_CATEGORIES.has(top))) return 'tool';
  switch (manifest.integration_type) {
    case 'device':
    case 'hub':
    case 'hardware':
      return 'device';
    case 'service':
      return 'service';
    case 'helper':
    case 'entity':
    case 'system':
      return 'tool';
    default:
      return LOCAL_IOT.has(manifest.iot_class) ? 'device' : 'service';
  }
}

/** Whether the manifest finds devices by DHCP alone, which the gateways do not do. */
export function discoversByDhcpOnly(manifest) {
  return (
    (manifest.dhcp ?? []).length > 0 &&
    !['zeroconf', 'ssdp', 'bluetooth', 'usb'].some((key) => (manifest[key] ?? []).length > 0)
  );
}

/**
 * First values of permissions.network from how the integration finds and
 * reaches its devices; the author adjusts them. `broadcast` says the
 * devices are found with a UDP broadcast.
 */
export function networkOf(manifest, { broadcast = false } = {}) {
  const channels = new Set();
  const connectivity = new Set(manifest.connectivity ?? []);
  const local = LOCAL_IOT.has(manifest.iot_class);
  const types = (manifest.zeroconf ?? []).map((entry) => String(typeof entry === 'string' ? entry : entry?.type));
  if (types.length > 0) channels.add('mdns');
  if (types.some((type) => /\._tcp(\.local\.?)?$/.test(type))) channels.add('tcp');
  if (types.some((type) => /\._udp(\.local\.?)?$/.test(type))) channels.add('datagram');
  if ((manifest.ssdp ?? []).length > 0) {
    channels.add('datagram');
    channels.add('tcp');
  }
  if ((manifest.bluetooth ?? []).length > 0 || connectivity.has('bluetooth')) channels.add('ble');
  if ((manifest.usb ?? []).length > 0 || connectivity.has('serial')) channels.add('serial');
  if ((manifest.mqtt ?? []).length > 0 || connectivity.has('mqtt') || connectivity.has('modbus')) channels.add('tcp');
  if (connectivity.has('knx') || broadcast) channels.add('datagram');
  if (connectivity.has('network') || (local && channels.size === 0)) channels.add('tcp');
  return CHANNELS.filter((channel) => channels.has(channel));
}

// ------------------------------------------------------------ UPSTREAM.md

const cell = (value) => String(value).replaceAll('|', '\\|').replaceAll('\n', ' ');
const list = (values) => (values?.length ? values.map(cell).join(', ') : '—');

/**
 * UPSTREAM.md of a mini program written after the integration `manifest`.
 * `revision` is the Home Assistant commit or null; `match` and `notes` come
 * from [discoveryRules]; `broadcast` is `{ reasons: [] }` when the devices
 * are found with a UDP broadcast; `haClass` is the entry of
 * ha-device-classes.json, if any.
 */
export function upstreamMarkdown({ manifest, revision, match, notes, network, broadcast, haClass }) {
  const domain = manifest.domain;
  const at = revision ?? 'dev';
  const lines = [];
  const push = (...items) => lines.push(...items);

  push(
    '# Upstream',
    '',
    `This mini program is written after the Home Assistant integration ${code(domain)} (${manifest.name}).`,
    'No code of Home Assistant is copied: the protocol is rewritten in JavaScript after the',
    'integration and the libraries it pins below. Update this file when you follow a newer',
    'Home Assistant or library version.',
    '',
    '| | |',
    '| --- | --- |',
    `| Home Assistant | [home-assistant/core](${HA_REPOSITORY}) at ${revision ? code(revision) : 'an unknown commit'} |`,
    `| Integration | [${code(`homeassistant/components/${domain}`)}](${HA_REPOSITORY}/tree/${at}/homeassistant/components/${domain}) |`,
    `| Documentation | ${manifest.documentation ? `<${manifest.documentation}>` : '—'} |`,
    `| Code owners | ${list(manifest.codeowners)} |`,
    `| Integration type | ${cell(manifest.integration_type ?? 'hub (the default)')} |`,
    `| IoT class | ${cell(manifest.iot_class ?? '—')} |`,
    `| Quality scale | ${cell(manifest.quality_scale ?? '—')} |`,
    `| Categories | ${list(manifest.categories)} |`,
    `| Connectivity | ${list(manifest.connectivity)} |`,
  );
  if (haClass) {
    push(`| Lane, family | ${cell(haClass.lane ?? '—')}, ${cell(haClass.family ?? '—')} (ha-device-classes.json) |`);
  }

  push('', '## Libraries', '');
  const requirements = manifest.requirements ?? [];
  if (requirements.length === 0) {
    push('The integration pins no library: the protocol is in the integration itself.');
  } else {
    push('| Library | Version | |', '| --- | --- | --- |');
    for (const text of requirements) {
      const { name, extras, operator, version } = parseRequirement(text);
      if (!name) {
        push(`| ${code(text)} | | not on PyPI |`);
        continue;
      }
      const exact = operator === '==' || operator === '===';
      const link = exact
        ? `[PyPI](https://pypi.org/project/${name}/${version}/)`
        : `[PyPI](https://pypi.org/project/${name}/)`;
      push(`| ${code(`${name}${extras}`)} | ${exact ? code(version) : cell(`${operator}${version}` || 'any')} | ${link} |`);
    }
  }

  push('', '## Discovery', '');
  const generated = Object.entries(match).filter(([kind]) => kind !== 'openWith');
  if (generated.length === 0) {
    push(
      'The manifest has no matcher the standard can hold, so `oih.plugin.json` has no discovery rule;',
      'it is listed under *Open with* (`match.openWith`) for port mappings the user adds by hand.',
    );
  } else {
    push('`npm run new -- --from-ha` took these rules into `oih.plugin.json` from the manifest:', '');
    for (const [kind, rules] of generated) {
      push(`- \`match.${kind}\`: ${rules.length} rule${rules.length === 1 ? '' : 's'}`);
    }
    if ((match.ble ?? []).some((rule) => rule.connectable)) {
      push(
        '',
        'Home Assistant matches only connectable advertisements unless a matcher says `"connectable": false`,',
        'so the rules taken from matchers without it carry `"connectable": true`.',
      );
    }
  }
  const channels = network.length > 0 ? network.map(code).join(', ') : 'empty';
  push('', `\`permissions.network\` starts as ${channels}: adjust it to what the protocol uses.`);

  if (notes.changed.length > 0) {
    push('', '### Changed on the way', '');
    for (const note of notes.changed) push(`- ${note}`);
  }
  if (notes.skipped.length > 0) {
    push('', '### Not taken over', '');
    for (const note of notes.skipped) push(`- ${note}`);
  }

  const usb = (manifest.usb ?? []).filter((entry) => entry.known_devices?.length);
  if (usb.length > 0) {
    push('', '### Known USB devices', '', '| vid:pid | Description | Devices |', '| --- | --- | --- |');
    for (const entry of usb) {
      const description = entry.description ? code(cell(entry.description)) : '';
      push(`| ${code(`${entry.vid ?? '?'}:${entry.pid ?? '?'}`)} | ${description} | ${list(entry.known_devices)} |`);
    }
  }

  const dhcp = manifest.dhcp ?? [];
  if (dhcp.length > 0) {
    push(
      '',
      '### DHCP',
      '',
      'Home Assistant also recognises these devices when they ask for an address. The gateways do not',
      'watch DHCP, so these matchers are only a reference (a host name or MAC prefix to look for):',
      '',
    );
    for (const entry of dhcp) {
      push(`- ${Object.entries(entry).map(([key, value]) => `${key}=${code(value)}`).join(', ') || '(empty)'}`);
    }
  }

  if ((manifest.mqtt ?? []).length > 0) {
    push('', '### MQTT', '', 'Devices announce themselves on these MQTT topics:', '');
    for (const topic of manifest.mqtt) push(`- ${code(topic)}`);
  }

  const models = manifest.homekit?.models ?? [];
  if (models.length > 0) {
    push(
      '',
      '### HomeKit',
      '',
      'Home Assistant hands HomeKit accessories (`_hap._tcp`, `_hap._udp`) to this integration when their',
      '`md` TXT value is one of these models, or starts with one and a space or `-`:',
      '',
      `${models.map(code).join(', ')}`,
      '',
      'To claim them, add rules such as `{"type": "_hap._tcp", "txt": {"md": "<model>*"}}` to `match.zeroconf`.',
    );
  }

  if (broadcast.reasons.length > 0) {
    push(
      '',
      '### Broadcast probe',
      '',
      'These devices are probably found with a UDP broadcast, which the manifest does not describe:',
      '',
    );
    for (const reason of broadcast.reasons) push(`- ${reason}`);
    push(
      '',
      'Find the probe in the library (the port and the bytes it sends) and write it by hand as',
      '`match.broadcast`: `[{"port": <port>, "payload": "<hex>"}]`. `permissions.network` has `datagram` for it.',
    );
  }
  return `${lines.join('\n')}\n`;
}
