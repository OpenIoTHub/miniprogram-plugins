// Types of sdk/link.js, apiLevel 2. Copy next to link.js for editor completion.

declare namespace OihLink {
  type Channel = 'tcp' | 'datagram' | 'ble' | 'serial' | 'mdns';
  type Data = string | ArrayBuffer | ArrayBufferView | number[];

  /** `link` of the launch context. */
  interface ContextLink {
    url: string;
    token: string;
    gateway: string;
    lan: boolean;
    network: Channel[];
    /** The device record the launch was opened from, or `''`. */
    device?: string;
  }

  interface Capability {
    id: string;
    [param: string]: unknown;
  }

  interface Info {
    gateway: string;
    lan: boolean;
    network: Channel[];
    capabilities: Capability[];
  }

  /** TLS made by the app on a `tcp()` connection. */
  interface TlsOptions {
    /** `verify` (default): system roots and the host name; `insecure`: any certificate. */
    mode?: 'verify' | 'insecure';
    /** SNI and the name the certificate is checked against; default the host (no SNI for an IP). */
    serverName?: string;
    alpn?: string[];
    /** A client certificate chain and its private key, PEM; both or neither. */
    cert?: Data;
    key?: Data;
  }

  interface TlsResult {
    /** The peer's leaf certificate, DER. */
    peerCertificate: ArrayBuffer | null;
    alpn: string | null;
  }

  /** Shaped like the TCPSocket of wx.createTCPSocket(). */
  interface TcpSocket {
    /** `tls` is present when the connection was opened with `{ tls }`. */
    onConnect(listener: (result: { tls?: TlsResult }) => void): void;
    onMessage(listener: (result: { message: ArrayBuffer }) => void): void;
    onError(listener: (result: { errMsg: string; code?: string }) => void): void;
    onClose(listener: (result: {}) => void): void;
    write(data: Data): void;
    close(): void;
  }

  interface Datagram {
    family: 4 | 6;
    host: string;
    port: number;
    data: ArrayBuffer;
  }

  interface DatagramChannel {
    send(host: string, port: number, data: Data): void;
    onMessage(listener: (datagram: Datagram) => void): void;
    onClose(listener: (result: {}) => void): void;
    close(): void;
  }

  interface MdnsService {
    name: string;
    type: string;
    domain: string;
    hostname: string;
    port: number;
    text: string[];
    ttl: number;
    addripv4: string[];
    addripv6: string[];
  }

  interface Config {
    get(name: string): Promise<unknown>;
    all(): Promise<Record<string, unknown>>;
    set(name: string, value: unknown): Promise<void>;
    remove(name: string): Promise<void>;
  }

  /** What finds the device again; at most 4 KiB as JSON. No credentials here. */
  interface DeviceHints {
    mdnsType?: string;
    instance?: string;
    host?: string;
    port?: number;
    ble?: string;
    [name: string]: unknown;
  }

  /** A device the user added with this mini program. */
  interface DeviceRecord {
    v: 1;
    /** Milliseconds since the epoch of the last change. */
    updated: number;
    /** 128 random bits in hex, chosen by the host. */
    id: string;
    /** The id of this mini program. */
    plugin: string;
    /** 1 to 64 characters. */
    name: string;
    /** The gateway it was added through; `''` on the phone's own network. */
    gateway: string;
    room: string;
    hints: DeviceHints;
  }

  interface DeviceFields {
    name?: string;
    room?: string;
    hints?: DeviceHints;
  }

  interface Devices {
    list(): Promise<DeviceRecord[]>;
    add(device: DeviceFields & { name: string }): Promise<DeviceRecord>;
    /** null when there is no such record of this mini program. */
    get(id: string): Promise<DeviceRecord | null>;
    /** Replaces only the members given. */
    update(id: string, patch: DeviceFields): Promise<DeviceRecord>;
    /** Also removes the values of `config.device(id)`. */
    remove(id: string): Promise<void>;
  }

  interface Link {
    /** false when the launch context has no link; every call then fails with `unsupported`. */
    readonly available: boolean;
    readonly gateway: string;
    readonly lan: boolean;
    readonly network: Channel[];
    /** The id of the device record this launch was opened from, or `''`. */
    readonly device: string;
    has(channel: Channel): boolean;
    info(): Promise<Info>;
    /** n (1 to 1024) bytes from the app's secure random generator; needs no channel. */
    random(n: number): Promise<Uint8Array>;
    /** Errors of a TLS handshake arrive in onError with the code `tls_certificate` or `tls_handshake`. */
    tcp(host: string, port: number, options?: { tls?: boolean | 'verify' | 'insecure' | TlsOptions }): TcpSocket;
    datagram(): Promise<DatagramChannel>;
    /** `timeout` in milliseconds, 500 to 10000. */
    mdns(type: string, options?: { timeout?: number }): Promise<MdnsService[]>;
    config: Config & { device(id: string): Config };
    devices: Devices;
  }
}

declare const link: {
  /** The link of a launch context; pass `oih.context`. */
  of(context: { link?: OihLink.ContextLink } | null | undefined): OihLink.Link;
  readonly channels: OihLink.Channel[];
  parseIPv6(text: string): number[] | null;
  formatIPv6(bytes: ArrayLike<number>): string;
};

export = link;
