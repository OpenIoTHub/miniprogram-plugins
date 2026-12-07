// Types of `window.oih`, the OpenIoTHub mini program SDK (apiLevel 1).
//
// Reference this file from your editor or TypeScript project:
//   /// <reference path="../../sdk/oih.d.ts" />

declare namespace Oih {
  /** How the endpoint was mapped to this mini program: the three ways of the standard. */
  type Match = 'mdnsType' | 'txt' | 'manual';

  /** Where the endpoint comes from. */
  type Origin =
    /** Found on the local network; `host` is the device itself. */
    | 'lan'
    /** Behind a gateway; `host:port` is a port of the app that tunnels to the device. */
    | 'tunnel'
    /** A device of the account that is controlled through the cloud MQTT server. */
    | 'cloud';

  /** The endpoint this mini program was opened for. */
  interface Endpoint {
    /** Stable identifier of the device or service. */
    id: string;
    /** Display name, including the name the user gave it. */
    name: string;
    /** `model` of the TXT record, or null. */
    model: string | null;
    /** mDNS service type such as `_http._tcp`, or null. */
    mdnsType: string | null;
    origin: Origin;
    /** Transport protocol of `port`. */
    protocol: 'tcp' | 'udp';
    /** Address the app connects to. For a tunnelled endpoint this is `127.0.0.1`. */
    host: string;
    port: number;
    /** Address of a tunnelled endpoint inside the gateway's network, or null. */
    remoteHost: string | null;
    remotePort: number | null;
    /** The TXT record of the device. */
    txt: Record<string, string>;
  }

  interface Theme {
    dark: boolean;
    primary: string;
    onPrimary: string;
    primaryContainer: string;
    onPrimaryContainer: string;
    secondaryContainer: string;
    onSecondaryContainer: string;
    background: string;
    surface: string;
    surfaceVariant: string;
    onSurface: string;
    onSurfaceVariant: string;
    outline: string;
    error: string;
    onError: string;
  }

  /** Everything the host hands to the mini program when it opens it. */
  interface Context {
    /** Level of the standard the host implements. */
    apiLevel: number;
    /** Base address of this session; every path of the mini program is below it. */
    baseUrl: string;
    plugin: { id: string; version: string };
    match: Match;
    endpoint: Endpoint;
    /** The permissions of the manifest, as granted. */
    permissions: { ports: boolean; internet: string[] };
    app: {
      name: string;
      version: string;
      /** `android`, `ios`, `macos`, `windows`, `linux`, or `dev` in the development server. */
      platform: string;
      /** Language of the app, such as `zh-CN`. */
      locale: string;
    };
    theme: Theme;
  }

  /** An error of the SDK or the host. */
  interface OihError extends Error {
    /**
     * `bad_request`, `permission_denied`, `unknown_method`, `unsupported`,
     * `quota_exceeded`, `unreachable`, `failed`, or `http_<status>`.
     */
    code: string;
  }

  /** Selects another port of the device; needs `"permissions": {"ports": true}`. */
  interface PortOption {
    port?: number;
  }

  interface Device {
    /** Same-origin address that reaches `path` on the device over HTTP(S). */
    url(path?: string, options?: PortOption & { https?: boolean }): string;
    /** `fetch()` against the device. */
    fetch(path?: string, init?: RequestInit, options?: PortOption & { https?: boolean }): Promise<Response>;
    /** Requests `path` and parses the JSON body; rejects on a status outside 2xx. */
    json<T = unknown>(path?: string, init?: RequestInit, options?: PortOption & { https?: boolean }): Promise<T>;
    /** WebSocket to a WebSocket endpoint of the device. */
    webSocket(path?: string, protocols?: string | string[], options?: PortOption & { tls?: boolean }): WebSocket;
    /**
     * TCP connection to the device over a WebSocket. Sent messages are written
     * to the connection; received bytes arrive as ArrayBuffer messages.
     * Close codes: 1000 closed by the device, 4500 could not connect, 4501 connection error.
     */
    tcp(options?: PortOption): WebSocket;
    /** UDP to the device over a WebSocket: one message is one datagram. */
    udp(options?: PortOption): WebSocket;
    /** Makes sure another port of the device can be reached. */
    reach(port: number): Promise<{ port: number }>;
    /** Gives the device a new display name in the app. */
    rename(name: string): Promise<string>;
  }

  interface Ui {
    setTitle(title: string): Promise<void>;
    toast(message: string, options?: { error?: boolean }): Promise<void>;
    /** Closes the mini program. */
    close(): Promise<void>;
    copy(text: string): Promise<void>;
    /** Opens the page of the app that shows the device's details. */
    showDeviceInfo(): Promise<void>;
    /** Asks the user, then opens the link outside the app. Resolves to whether it was opened. */
    openExternal(url: string): Promise<boolean>;
  }

  /** Key-value storage kept by the app; values are anything JSON can hold. */
  interface Storage {
    get<T = unknown>(key: string): Promise<T | null>;
    set(key: string, value: unknown): Promise<void>;
    remove(key: string): Promise<void>;
    keys(): Promise<string[]>;
    clear(): Promise<void>;
  }

  interface Sdk {
    apiLevel: number;
    context: Context;
    /** Shorthand for `context.endpoint`. */
    endpoint: Endpoint;
    /** Language of the app. */
    locale: string;
    /** Picks the text for the app language from `{en: '…', zh: '…'}`. */
    localize(texts: string | Record<string, string> | null | undefined): string;
    device: Device;
    ui: Ui;
    /** Shared by every device this mini program opens; `storage.device` is per device. */
    storage: Storage & { device: Storage };
    /** Calls a host method by name. */
    call<T = unknown>(method: string, args?: Record<string, unknown>): Promise<T>;
    OihError(code: string, message?: string): OihError;
  }
}

declare const oih: Oih.Sdk;

interface Window {
  oih: Oih.Sdk;
}
