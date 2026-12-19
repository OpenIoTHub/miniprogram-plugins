// The launch context (STANDARD.md 4.1) as the development tools build it, and
// its encoding in the query of the entry page.

import { API_LEVEL } from './standard.mjs';

/** The query parameter that carries the launch context. */
export const QUERY_KEY = 'oih';

/** Colours of the app's light and dark themes, as the app hands them over. */
export const THEMES = {
  light: {
    dark: false,
    primary: '#1677ff',
    onPrimary: '#ffffff',
    primaryContainer: '#ebf3ff',
    onPrimaryContainer: '#0b3d91',
    secondaryContainer: '#e8f1ff',
    onSecondaryContainer: '#123a7a',
    background: '#f4f6f9',
    surface: '#ffffff',
    surfaceVariant: '#edf0f5',
    cardSubtle: '#f1f4f8',
    onSurface: '#1d2129',
    onSurfaceVariant: '#5c6675',
    outline: '#e6eaf0',
    error: '#f53f3f',
    onError: '#ffffff',
    success: '#07c160',
    successBg: '#e9f8ef',
    warning: '#ed7b2f',
    warningBg: '#fff3e6',
    info: '#1677ff',
    infoBg: '#ebf3ff',
    dangerBg: '#ffece8',
    neutralBg: '#f1f3f7',
    cardShadow: '0 3px 14px rgba(29, 33, 41, 0.05)',
  },
  dark: {
    dark: true,
    primary: '#4096ff',
    onPrimary: '#ffffff',
    primaryContainer: '#132642',
    onPrimaryContainer: '#d6e8ff',
    secondaryContainer: '#1b2b45',
    onSecondaryContainer: '#d6e8ff',
    background: '#0e1117',
    surface: '#171b24',
    surfaceVariant: '#252c3a',
    cardSubtle: '#202633',
    onSurface: '#f0f3f8',
    onSurfaceVariant: '#98a2b3',
    outline: '#283040',
    error: '#ff6b6b',
    onError: '#ffffff',
    success: '#2ed47a',
    successBg: '#123022',
    warning: '#ffa940',
    warningBg: '#332410',
    info: '#4096ff',
    infoBg: '#132642',
    dangerBg: '#36191d',
    neutralBg: '#232936',
    cardShadow: 'none',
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
