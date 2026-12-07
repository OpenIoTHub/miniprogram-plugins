// The plugin standard as code: the two JSON Schemas and the matching rules.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import Ajv2020 from 'ajv/dist/2020.js';

/** Level of the standard this repository implements. */
export const API_LEVEL = 1;

export const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

function readJson(relative) {
  return JSON.parse(readFileSync(new URL(`../../${relative}`, import.meta.url), 'utf8'));
}

export const manifestSchema = readJson('schema/manifest.schema.json');
export const indexSchema = readJson('schema/index.schema.json');

/**
 * The same schema with every object closed: members the standard does not
 * define are reported. Hosts ignore such members, so a typo in a member name
 * would otherwise go unnoticed until the mini program misbehaves.
 */
function closed(schema) {
  if (Array.isArray(schema)) return schema.map(closed);
  if (schema === null || typeof schema !== 'object') return schema;
  const copy = {};
  for (const [key, value] of Object.entries(schema)) {
    // The values of `properties` and `$defs` are schemas keyed by name.
    copy[key] =
      key === 'properties' || key === '$defs'
        ? Object.fromEntries(Object.entries(value).map(([name, sub]) => [name, closed(sub)]))
        : closed(value);
  }
  if (copy.properties && copy.additionalProperties === undefined) {
    copy.additionalProperties = false;
  }
  return copy;
}

const ajv = new Ajv2020({ allErrors: true });
const validateManifest = ajv.compile(manifestSchema);
const validateIndex = ajv.compile(indexSchema);
const validateManifestClosed = new Ajv2020({ allErrors: true }).compile(closed(manifestSchema));

/** Follows a local `$ref` so that the members of the target are visible. */
function resolved(schema, root) {
  if (!schema || typeof schema.$ref !== 'string') return schema;
  let target = root;
  for (const token of schema.$ref.replace(/^#\//, '').split('/')) target = target?.[token];
  return { ...resolved(target, root), ...schema };
}

/** The closest `description` in the schema for the member at `pointer`. */
function describe(root, pointer) {
  let node = resolved(root, root);
  let description = '';
  for (const token of pointer.split('/').slice(1)) {
    if (!node) break;
    if (node.properties && Object.hasOwn(node.properties, token)) {
      node = resolved(node.properties[token], root);
    } else if (node.items && /^\d+$/.test(token)) {
      node = resolved(node.items, root);
    } else if (node.additionalProperties && typeof node.additionalProperties === 'object') {
      node = resolved(node.additionalProperties, root);
    } else {
      break;
    }
    if (node?.description) description = node.description;
  }
  return description;
}

/**
 * Turns validator errors into problems, one per location:
 * `{ at: '/match/txt/0', message: '…', hint: '…' }`.
 */
function problems(errors, schema) {
  const byLocation = new Map();
  for (const error of errors ?? []) {
    let at = error.instancePath;
    let message = error.message;
    if (error.keyword === 'additionalProperties') {
      at = `${at}/${error.params.additionalProperty}`;
      message = 'is not a member the standard defines';
    } else if (error.keyword === 'propertyNames') {
      message = `"${error.params.propertyName}" is not a valid name here`;
    } else if (error.keyword === 'required') {
      message = `"${error.params.missingProperty}" is required`;
    } else if (error.keyword === 'const') {
      message = `must be ${JSON.stringify(error.params.allowedValue)}`;
    } else if (error.keyword === 'enum') {
      message = `must be one of ${error.params.allowedValues.join(', ')}`;
    }
    const messages = byLocation.get(at) ?? new Set();
    messages.add(message);
    byLocation.set(at, messages);
  }
  return [...byLocation].map(([at, messages]) => ({
    at,
    message: [...messages].join('; '),
    hint: describe(schema, at),
  }));
}

/**
 * Problems of a manifest; an empty list means it conforms.
 * With `closed`, members the standard does not define are problems too.
 */
export function manifestProblems(manifest, { closed: strict = false } = {}) {
  const validate = strict ? validateManifestClosed : validateManifest;
  return validate(manifest) ? [] : problems(validate.errors, manifestSchema);
}

/** Problems of a catalog index. */
export function indexProblems(index) {
  return validateIndex(index) ? [] : problems(validateIndex.errors, indexSchema);
}

export function formatProblem(problem) {
  const where = problem.at === '' ? '(manifest)' : problem.at;
  return problem.hint
    ? `${where}: ${problem.message}\n      ${problem.hint}`
    : `${where}: ${problem.message}`;
}

// ------------------------------------------------------------------ matching

/** `*` matches any run of characters, everything else matches itself. */
export function globMatch(pattern, value) {
  const expression = pattern
    .split('*')
    .map((literal) => literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${expression}$`, 's').test(value);
}

/** Whether a TXT rule (`{ key: pattern }`) matches a TXT record. */
export function txtRuleMatches(rule, txt) {
  const folded = Object.fromEntries(
    Object.entries(txt).map(([key, value]) => [key.toLowerCase(), value]),
  );
  const conditions = Object.entries(rule);
  return (
    conditions.length > 0 &&
    conditions.every(
      ([key, pattern]) => typeof folded[key] === 'string' && globMatch(pattern, folded[key]),
    )
  );
}

/** The TXT rules of a manifest, including the built-in one (model equals the id). */
export function txtRules(manifest) {
  return [{ model: manifest.id }, ...(manifest.match?.txt ?? [])];
}

/** The name of a manifest in a language: exact tag, same language, English, any. */
export function localize(text, locale = 'en') {
  if (text == null) return '';
  if (typeof text === 'string') return text;
  const tags = Object.fromEntries(
    Object.entries(text).map(([tag, value]) => [tag.toLowerCase(), value]),
  );
  const tag = locale.replaceAll('_', '-').toLowerCase();
  const language = tag.split('-')[0];
  const sameLanguage = Object.keys(tags).find((key) => key.split('-')[0] === language);
  return tags[tag] ?? tags[language] ?? tags[sameLanguage] ?? tags.en ?? Object.values(tags)[0];
}
