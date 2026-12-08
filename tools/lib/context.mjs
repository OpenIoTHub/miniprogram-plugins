// The launch context (STANDARD.md 4.1) as the development tools build it, and
// its encoding in the query of the entry page.

import { API_LEVEL } from './standard.mjs';

/** The query parameter that carries the launch context. */
export const QUERY_KEY = 'oih';

/** Colours of the app's light and dark themes, as the app hands them over. */
export const THEMES = {
  light: {
    dark: false,
    primary: '#1565c0',
    onPrimary: '#ffffff',
    primaryContainer: '#d4e3ff',
    onPrimaryContainer: '#001c3a',
    secondaryContainer: '#dae2f9',
    onSecondaryContainer: '#131c2b',
    background: '#f8f9ff',
    surface: '#f8f9ff',
    surfaceVariant: '#e0e2ec',
    onSurface: '#191c20',
    onSurfaceVariant: '#43474e',
    outline: '#74777f',
    error: '#ba1a1a',
    onError: '#ffffff',
  },
  dark: {
    dark: true,
    primary: '#a5c8ff',
    onPrimary: '#00315e',
    primaryContainer: '#004785',
    onPrimaryContainer: '#d4e3ff',
    secondaryContainer: '#3e4759',
    onSecondaryContainer: '#dae2f9',
    background: '#111418',
    surface: '#111418',
    surfaceVariant: '#43474e',
    onSurface: '#e1e2e8',
    onSurfaceVariant: '#c3c6cf',
    outline: '#8d9199',
    error: '#ffb4ab',
    onError: '#690005',
  },
};

/** base64url of the UTF-8 JSON of `context`, without padding. */
export function encodeContext(context) {
  return Buffer.from(JSON.stringify(context), 'utf8').toString('base64url');
}

/** The inverse of [encodeContext]. */
export function decodeContext(encoded) {
  return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
}

/** The entry path with the launch context: `pages/index/index?oih=…`. */
export function launchPath(entry, context) {
  return `${entry}?${QUERY_KEY}=${encodeContext(context)}`;
}

/**
 * The launch context for `declaration` and `endpoint`. `ports` maps device
 * ports of permissions.ports to the address to connect to; on the local
 * network that is the device itself. `link`, when given, is the `link`
 * member (STANDARD.md 4.4): `{ url, token, gateway, lan, network, device }`.
 */
export function buildContext({
  declaration,
  endpoint,
  match,
  ports,
  link,
  locale = 'en',
  dark = false,
  platform = 'dev',
  appVersion = '0.0.0',
}) {
  const granted = ports ?? {};
  if (!ports) {
    for (const port of declaration.permissions?.ports ?? []) {
      granted[String(port)] = { host: endpoint.host, port };
    }
  }
  const context = {
    apiLevel: API_LEVEL,
    plugin: { id: declaration.id, version: declaration.version },
    match,
    endpoint,
    ports: granted,
    permissions: {
      ports: declaration.permissions?.ports ?? [],
      internet: declaration.permissions?.internet ?? [],
    },
    app: { name: 'openiothub-dev', version: appVersion, platform, locale },
    theme: dark ? THEMES.dark : THEMES.light,
  };
  if (link) context.link = link;
  return context;
}
