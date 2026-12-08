#!/usr/bin/env node
// Starts a new mini program in plugins/<id> from examples/com.example.template.
//
//   npm run new -- <id> [--name <display name>] [--author <your name>]
//
// Or after a Home Assistant integration: the discovery rules, name, category
// and link channels of the declaration come from its manifest.json, and
// UPSTREAM.md names the Home Assistant commit and the libraries it pins.
//
//   npm run new -- [<id>] --from-ha <domain> --ha <home-assistant checkout>
//                  [--name <display name>] [--author <name>]
//                  [--classes <ha-device-classes.json>] [--parent <directory>]
//
//   <id>        default cloud.iothub.ha.<domain>; choose one after the
//               protocol's or the vendor's domain, such as io.esphome.native-api
//   --classes   the classification of the OpenIoTHub repository; its
//               broadcast_probe marks integrations found with a UDP broadcast
//   --parent    where the directory <id> is made (default plugins/)

import { existsSync } from 'node:fs';
import { copyFile, cp, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import {
  broadcastSources,
  categoryOf,
  classOf,
  discoveryRules,
  discoversByDhcpOnly,
  gitRevision,
  locateIntegration,
  networkOf,
  upstreamMarkdown,
} from './lib/ha-manifest.mjs';
import {
  appIdOf,
  DECLARATION_FILE,
  declarationProblems,
  formatProblem,
  repoRoot,
} from './lib/standard.mjs';

export const TEMPLATE = join(repoRoot, 'examples', 'com.example.template');
/** The link client a mini program after Home Assistant starts with, as utils/link.js. */
export const LINK_CLIENT = join(repoRoot, 'sdk', 'link.js');
export const UPSTREAM_FILE = 'UPSTREAM.md';
export const HA_DEFAULT_AUTHOR = 'OpenIoTHub';

const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));
const writeJson = (path, value) => writeFile(path, `${JSON.stringify(value, null, 2)}\n`);

/** Copies the template to `directory` with `declaration`, project.config.json and the title of app.json. */
async function writeSkeleton(directory, declaration) {
  await cp(TEMPLATE, directory, { recursive: true });
  await writeJson(join(directory, DECLARATION_FILE), declaration);

  const project = await readJson(join(directory, 'project.config.json'));
  project.appid = appIdOf(declaration.id);
  project.projectname = declaration.id;
  await writeJson(join(directory, 'project.config.json'), project);

  const app = await readJson(join(directory, 'app.json'));
  app.window = { ...app.window, navigationBarTitleText: declaration.name };
  await writeJson(join(directory, 'app.json'), app);
}

/**
 * Copies the template to `parent/<id>` and fills in the declaration,
 * project.config.json and the title of app.json. Returns `{ directory }`, or
 * `{ problems }` when the id or name is not acceptable.
 */
export async function scaffold({ id, name, author, parent = join(repoRoot, 'plugins') }) {
  const declaration = await readJson(join(TEMPLATE, DECLARATION_FILE));
  declaration.id = id;
  declaration.version = '0.1.0';
  declaration.name = name ?? id.split('.').at(-1);
  declaration.author = { name: author };
  const problems = declarationProblems(declaration, { closed: true });
  if (problems.length > 0) return { problems: problems.map(formatProblem) };

  const directory = join(parent, id);
  if (existsSync(directory)) return { problems: [`${directory} already exists`] };
  await writeSkeleton(directory, declaration);
  return { directory };
}

/** The id of a mini program after the integration `domain` when none is given. */
export function haDefaultId(domain) {
  return `cloud.iothub.ha.${domain.replaceAll('_', '-')}`;
}

/**
 * Like [scaffold], after the Home Assistant integration `domain` of the
 * checkout `ha`: the declaration gets the discovery rules, name, category and
 * first link channels of its manifest and `requires.host: ["link"]`; the
 * directory gets utils/link.js and UPSTREAM.md. `classes` is
 * docs/ha-device-classes.json of the OpenIoTHub repository, optional.
 *
 * Returns `{ directory, declaration, revision, notes, broadcast }` or
 * `{ problems }`. `notes` has the matchers that were `changed` or `skipped`,
 * `broadcast` the reasons to think the devices are found with a UDP broadcast.
 */
export async function scaffoldFromHa({
  domain,
  ha,
  id,
  name,
  author = HA_DEFAULT_AUTHOR,
  parent = join(repoRoot, 'plugins'),
  classes,
}) {
  if (!/^[a-z0-9_]+$/.test(domain ?? '')) {
    return { problems: [`"${domain}" is not a Home Assistant domain (lower case letters, digits and "_")`] };
  }
  if (!ha) return { problems: ['name the Home Assistant checkout with --ha'] };
  const found = locateIntegration(ha, domain);
  if (!found) return { problems: [`no homeassistant/components/${domain}/manifest.json under ${resolve(ha)}`] };
  let manifest;
  try {
    manifest = await readJson(join(found.directory, 'manifest.json'));
  } catch (error) {
    return { problems: [`${domain}/manifest.json: ${error.message}`] };
  }
  manifest.domain ??= domain;
  if (manifest.integration_type === 'virtual') {
    const where = manifest.supported_by
      ? `; its devices are handled by "${manifest.supported_by}": use --from-ha ${manifest.supported_by}`
      : manifest.iot_standards
        ? `; its devices speak ${manifest.iot_standards.join(', ')}`
        : '';
    return { problems: [`"${domain}" is a virtual integration, a brand without code of its own${where}`] };
  }

  let haClass = null;
  if (classes) {
    try {
      haClass = await classOf(classes, domain);
    } catch (error) {
      return { problems: [`--classes ${classes}: ${error.message}`] };
    }
  }
  const revision = await gitRevision(found.root);
  const broadcast = [];
  if (haClass?.broadcast_probe) broadcast.push('ha-device-classes.json marks it with `broadcast_probe`');
  const sources = await broadcastSources(found.directory);
  if (sources.length > 0) {
    broadcast.push(`the integration sends a UDP broadcast in ${sources.map((path) => `\`${path}\``).join(', ')}`);
  }
  if (discoversByDhcpOnly(manifest)) {
    broadcast.push('the manifest finds the devices by DHCP alone; their libraries usually probe with a broadcast');
  }

  const { match, notes } = discoveryRules(manifest);
  if (Object.keys(match).length === 0) match.openWith = {};
  const network = networkOf(manifest, { broadcast: broadcast.length > 0 });
  const title = (name ?? manifest.name ?? domain).trim().slice(0, 60).trim();
  const template = await readJson(join(TEMPLATE, DECLARATION_FILE));
  const declaration = {
    $schema: template.$schema,
    apiLevel: template.apiLevel,
    id: id ?? haDefaultId(domain),
    version: '0.1.0',
    name: title,
    description: {
      en: `Controls ${title} devices, written after the Home Assistant integration "${domain}".`,
      zh: `控制 ${title} 设备，参照 Home Assistant 集成「${domain}」编写。`,
    },
    author: { name: author },
    license: template.license,
    category: categoryOf(manifest),
    icon: template.icon,
    match,
    requires: { host: ['link'] },
  };
  if (network.length > 0) declaration.permissions = { network };
  const problems = declarationProblems(declaration, { closed: true });
  if (problems.length > 0) return { problems: problems.map(formatProblem) };

  const directory = join(parent, declaration.id);
  if (existsSync(directory)) return { problems: [`${directory} already exists`] };
  await writeSkeleton(directory, declaration);
  await copyFile(LINK_CLIENT, join(directory, 'utils', 'link.js'));
  await writeFile(
    join(directory, UPSTREAM_FILE),
    upstreamMarkdown({ manifest, revision, match, notes, network, broadcast: { reasons: broadcast }, haClass }),
  );
  return { directory, declaration, revision, notes, broadcast };
}

function fromHaSummary(result, domain, idGiven) {
  const { declaration } = result;
  const fromHere = relative(process.cwd(), result.directory);
  const shown = fromHere !== '' && !fromHere.startsWith('..') ? fromHere : result.directory;
  console.log(`Created ${shown}`);
  console.log(
    `  after the Home Assistant integration ${domain}` +
      (result.revision ? ` at ${result.revision.slice(0, 8)}` : ' (commit unknown: no .git in the checkout)'),
  );
  if (!idGiven) {
    console.log(`  ! the id ${declaration.id} is a placeholder: pass one after the protocol's or the vendor's`);
    console.log('    domain as the first argument, such as io.esphome.native-api');
  }
  const rules = Object.entries(declaration.match)
    .filter(([kind]) => kind !== 'openWith')
    .map(([kind, list]) => `match.${kind} ${list.length}`);
  console.log(`  ${rules.length > 0 ? rules.join(', ') : 'no discovery rule; listed under Open with'}`);
  console.log(`  permissions.network ${declaration.permissions?.network.join(', ') ?? 'none'}; requires.host link`);
  for (const note of [...result.notes.changed, ...result.notes.skipped]) console.log(`  ! ${note}`);
  if (result.broadcast.length > 0) {
    console.log('  ! probably found with a UDP broadcast: write match.broadcast by hand (see UPSTREAM.md)');
  }
  console.log(`Next: read ${join(shown, UPSTREAM_FILE)}, then npm run dev -- ${shown} --device <host:port>`);
}

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      name: { type: 'string' },
      author: { type: 'string' },
      'from-ha': { type: 'string' },
      ha: { type: 'string' },
      classes: { type: 'string' },
      parent: { type: 'string' },
    },
    allowPositionals: true,
  });
  const parent = values.parent ? resolve(values.parent) : undefined;
  const domain = values['from-ha'];
  if (domain !== undefined) {
    if (positionals.length > 1 || !values.ha) {
      console.error('usage: npm run new -- [<id>] --from-ha <domain> --ha <home-assistant checkout>');
      console.error('         [--name <display name>] [--author <name>] [--classes <ha-device-classes.json>]');
      console.error('         [--parent <directory>]');
      process.exit(2);
    }
    const result = await scaffoldFromHa({
      domain,
      ha: values.ha,
      id: positionals[0],
      name: values.name,
      author: values.author,
      parent,
      classes: values.classes,
    });
    if (result.problems) {
      for (const problem of result.problems) console.error(`  ✗ ${problem}`);
      process.exit(1);
    }
    fromHaSummary(result, domain, positionals.length === 1);
    return;
  }
  if (positionals.length !== 1 || !values.author) {
    console.error('usage: npm run new -- <id> --author <your name> [--name <display name>]');
    console.error('  <id> is a reverse-domain name under a domain you control,');
    console.error('  for example io.github.yourname.devices.lamp');
    console.error('   or: npm run new -- [<id>] --from-ha <domain> --ha <home-assistant checkout>');
    process.exit(2);
  }
  const result = await scaffold({ id: positionals[0], name: values.name, author: values.author, parent });
  if (result.problems) {
    for (const problem of result.problems) console.error(`  ✗ ${problem}`);
    process.exit(1);
  }
  console.log(`Created ${result.directory}`);
  console.log(`Next: npm run dev -- ${result.directory} --device <host:port of your device>`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
