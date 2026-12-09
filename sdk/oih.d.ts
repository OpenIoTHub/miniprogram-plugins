// Types of sdk/oih.js, apiLevel 2. Copy next to oih.js for editor completion.

declare namespace Oih {
  /** `setup`: opened without a device, to add one (declaration `setup`). */
  type Match = 'mdnsType' | 'txt' | 'manual' | 'zeroconf' | 'ssdp' | 'broadcast' | 'setup';
  type Origin = 'lan' | 'tunnel' | 'cloud';

  interface Address {
    host: string;
    port: number;
  }

  interface Endpoint {
    id: string;
    name: string;
    model: string | null;
    mdnsType: string | null;
    origin: Origin;
    protocol: 'tcp' | 'udp';
    /**
     * Address the mini program connects to; for a tunnel a port of the app on
     * 127.0.0.1. `''` (port 0) for a `setup` launch and a cloud device record.
     */
    host: string;
    port: number;
    remoteHost: string | null;
    remotePort: number | null;
    txt: Record<string, string>;
  }

  interface Theme {
    dark: boolean;
    [colour: string]: string | boolean;
  }

  interface Context {
    apiLevel: number;
    plugin: { id: string; version: string };
    match: Match;
    endpoint: Endpoint;
    /** permissions.ports as granted: device port → address to connect to. */
    ports: Record<string, Address>;
    permissions: { ports: number[]; internet: string[] };
    app: {
      name: string;
      version: string;
      platform: 'android' | 'ios' | 'macos' | 'windows' | 'linux' | 'dev';
      locale: string;
    };
    theme: Theme;
  }

  interface OihError extends Error {
    name: 'OihError';
    code: string;
  }

  interface PortOption {
    port?: number;
  }

  interface RequestInit {
    method?: string;
    data?: unknown;
    header?: Record<string, string>;
    timeout?: number;
    dataType?: string;
    responseType?: 'text' | 'arraybuffer';
  }

  interface RequestResult {
    statusCode: number;
    header: Record<string, string>;
    data: unknown;
  }

  interface Udp {
    socket: any;
    address: string;
    port: number;
    send(message: string | ArrayBuffer): void;
    close(): void;
  }

  interface WebSocketCallbacks {
    success?(result: { errMsg: string }): void;
    fail?(result: { errMsg: string }): void;
    complete?(result: { errMsg: string }): void;
  }

  /**
   * A WebSocket with the events of wx.SocketTask. Without `tls` it is the
   * helper's own client over wx.createTCPSocket (the containers only open
   * wss://); with `tls` it is the container's wx.connectSocket task.
   */
  interface WebSocket {
    /** 0 connecting, 1 open, 2 closing, 3 closed. */
    readonly readyState: number;
    onOpen(listener: (result: { header: Record<string, string> }) => void): void;
    onMessage(listener: (result: { data: string | ArrayBuffer }) => void): void;
    onError(listener: (result: { errMsg: string }) => void): void;
    onClose(listener: (result: { code: number; reason: string }) => void): void;
    send(options: WebSocketCallbacks & { data: string | ArrayBuffer }): void;
    close(options?: WebSocketCallbacks & { code?: number; reason?: string }): void;
  }

  interface Device {
    address(options?: PortOption): Address;
    url(path?: string, options?: PortOption & { https?: boolean }): string;
    request(path?: string, init?: RequestInit, options?: PortOption & { https?: boolean }): Promise<RequestResult>;
    json<T = unknown>(path?: string, init?: RequestInit, options?: PortOption & { https?: boolean }): Promise<T>;
    webSocket(path?: string, options?: PortOption & { tls?: boolean; protocols?: string[]; header?: Record<string, string> }): WebSocket;
    /** A wx.TCPSocket that connects after the current task, so listeners added right away see every event. */
    tcp(options?: PortOption): any;
    udp(options?: PortOption): Udp;
    /** Another TCP port of this device. On the local network this is the device itself; behind a gateway the app maps it. */
    reach(port: number): Promise<Address>;
    rename(name: string): Promise<string>;
  }

  interface Ui {
    setTitle(title: string): Promise<void>;
    toast(message: string, options?: { error?: boolean }): Promise<void>;
    copy(text: string): Promise<void>;
    close(): Promise<void>;
    showDeviceInfo(): Promise<void>;
    openExternal(url: string): Promise<boolean>;
  }

  interface StorageScope {
    get<T = unknown>(key: string): Promise<T | null>;
    set(key: string, value: unknown): Promise<void>;
    remove(key: string): Promise<void>;
    keys(): Promise<string[]>;
    clear(): Promise<void>;
  }

  interface Storage extends StorageScope {
    device: StorageScope;
  }

  interface Sdk {
    readonly apiLevel: 2;
    readonly context: Context;
    readonly endpoint: Endpoint;
    readonly locale: string;
    OihError: (code: string, message?: string) => OihError;
    init(options: { query?: Record<string, string> } | Record<string, string>): Context;
    ready(options: { query?: Record<string, string> } | Record<string, string>): Promise<Context>;
    decodeContext(encoded: string): Context;
    localize(texts: string | Record<string, string> | null | undefined): string;
    themeStyle(): string;
    call<T = unknown>(event: string, data?: Record<string, unknown>): Promise<T>;
    device: Device;
    ui: Ui;
    storage: Storage;
  }
}

declare const oih: Oih.Sdk;
export = oih;
