// Types of sdk/link.js, apiLevel 2. Copy next to link.js for editor completion.

declare namespace OihLink {
  type Channel = 'tcp' | 'datagram' | 'ble' | 'serial' | 'mdns';
  type Feature = 'tls' | 'ble' | 'serial' | 'multicast' | 'random' | 'datagram-port' | 'cloud' | 'authorize';
  type Via = 'local' | 'cloud';
  type Data = string | ArrayBuffer | ArrayBufferView | number[];

  /** `link` of the launch context. */
  interface ContextLink {
    url: string;
    token: string;
    gateway: string;
    lan: boolean;
    /** Absent in an app older than the cloud route, which is always local. */
    via?: Via;
    network: Channel[];
    /** The device record the launch was opened from, or `''`. */
    device?: string;
    /** Host features of the link (requires.host names); absent in an older app. */
    features?: string[];
  }

  interface Capability {
    id: string;
    [param: string]: unknown;
  }

  interface Info {
    gateway: string;
    lan: boolean;
    via?: Via;
    network: Channel[];
    /** The same list as Link.features; absent in an older app. */
    features?: string[];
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
    /** The peer's leaf certificate, DER; always there (STANDARD 4.4). */
    peerCertificate: ArrayBuffer;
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
    /** The local port bound with `{ port }`, or null when the app picked one. */
    port: number | null;
    send(host: string, port: number, data: Data): void;
    onMessage(listener: (datagram: Datagram) => void): void;
    onClose(listener: (result: {}) => void): void;
    close(): void;
  }

  /** Errors of ble commands: code is one of these, `att` the ATT error code of a `gatt` failure. */
  type BleErrorCode = 'bad_request' | 'busy' | 'not_connected' | 'timeout' | 'gatt' | 'failed';

  interface BleAdvertisement {
    /** AA:BB:CC:DD:EE:FF */
    address: string;
    addressType: 'public' | 'random' | null;
    /** dBm; 127 when unknown. */
    rssi: number;
    /** The raw advertising data (AD structures). */
    data: ArrayBuffer;
    scanResponse: ArrayBuffer | null;
    connectable: boolean;
  }

  interface BleDescriptor {
    uuid: string;
    handle: number;
  }

  interface BleCharacteristic {
    uuid: string;
    /** The value handle: read, write and subscribe take this one. */
    handle: number;
    /** e.g. ['read', 'write', 'writeWithoutResponse', 'notify', 'indicate']. */
    properties: string[];
    descriptors?: BleDescriptor[];
  }

  interface BleService {
    uuid: string;
    start: number;
    end: number;
    characteristics: BleCharacteristic[];
  }

  /** The frames of the gateway's ble service (PROTOCOL §6.6); values are ArrayBuffers here. */
  interface BleChannel {
    /** `active` asks for scan responses. Advertisements arrive in onAdvertisement. */
    scan(options?: { active?: boolean }): Promise<void>;
    stopScan(): Promise<void>;
    /** `timeout` in milliseconds. */
    connect(
      address: string,
      options?: { addressType?: 'public' | 'random'; timeout?: number },
    ): Promise<{ conn: number; mtu: number }>;
    disconnect(conn: number): Promise<void>;
    services(conn: number): Promise<BleService[]>;
    read(conn: number, handle: number): Promise<ArrayBuffer>;
    /** `response` (default true): a write request rather than a write command. */
    write(conn: number, handle: number, value: Data, options?: { response?: boolean }): Promise<void>;
    /** `enable` (default true); `indicate` for indications rather than notifications. */
    subscribe(conn: number, handle: number, options?: { enable?: boolean; indicate?: boolean }): Promise<void>;
    /** Any command of the protocol; resolves with its reply as JSON (values in hex). */
    request(op: string, fields?: Record<string, unknown>): Promise<Record<string, unknown>>;
    onAdvertisement(listener: (advertisement: BleAdvertisement) => void): void;
    onNotify(listener: (notification: { conn: number; handle: number; value: ArrayBuffer }) => void): void;
    onDisconnected(listener: (result: { conn: number; reason: number }) => void): void;
    /** Ends the channel; the gateway drops its connections made through it. */
    onClose(listener: (result: {}) => void): void;
    close(): void;
  }

  /** The strings are `''` when the gateway cannot tell. */
  interface SerialPortInfo {
    /** What open() takes: /dev/ttyUSB0, /dev/cu.…, COM3, uart1. */
    name: string;
    description: string;
    manufacturer: string;
    serialNumber: string;
    /** 4 upper-case hex digits, e.g. '10C4'. */
    vid: string;
    pid: string;
  }

  interface SerialOptions {
    /** Default 115200. */
    baudRate?: number;
    /** 5 to 8, default 8. */
    dataBits?: number;
    /** 1 or 2, default 1. */
    stopBits?: number;
    parity?: 'none' | 'odd' | 'even';
    rtscts?: boolean;
    /** Milliseconds, 0 to 25500. */
    interCharacterTimeout?: number;
    /** 0 to 255, default 1. */
    minimumReadSize?: number;
    rs485?: {
      enable?: boolean;
      rtsHighDuringSend?: boolean;
      rtsHighAfterSend?: boolean;
      rxDuringTx?: boolean;
      /** Milliseconds, 0 to 10000. */
      delayRtsBeforeSend?: number;
      delayRtsAfterSend?: number;
    };
  }

  interface SerialChannel {
    write(data: Data): void;
    onMessage(listener: (result: { message: ArrayBuffer }) => void): void;
    onClose(listener: (result: {}) => void): void;
    close(): void;
  }

  interface Serial {
    /** Fails with `unsupported` when the gateway cannot list its ports. */
    list(): Promise<SerialPortInfo[]>;
    /** Fails with `gateway` when the gateway cannot open the port. */
    open(name: string, options?: SerialOptions): Promise<SerialChannel>;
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
    /** The gateway it was added through; `''` on the phone's own network and for cloud devices. */
    gateway: string;
    room: string;
    hints: DeviceHints;
    /** 'cloud' for a device reached through the internet; absent otherwise. */
    via?: 'cloud';
    /** A newer app may add members; they are kept. */
    [member: string]: unknown;
  }

  /** A login in the system browser, started by `authorize()`. */
  interface Authorization {
    id: string;
    /** false when the app could not listen on the redirect's port (or there was none). */
    listening: boolean;
    /** The address the browser came back to, or null (expired, cancelled, replaced, not listening). */
    wait(): Promise<string | null>;
    cancel(): Promise<void>;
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
    /** 'cloud' on the cloud route: tcp reaches the internet and new records are cloud ones. */
    readonly via: Via;
    readonly network: Channel[];
    /** The id of the device record this launch was opened from, or `''`. */
    readonly device: string;
    has(channel: Channel): boolean;
    /**
     * Whether the app knows a feature of the link, at once from the launch
     * context: 'tls', 'ble', 'serial', 'multicast', 'random', 'cloud', 'authorize', or the
     * requires.host names ('link-tls' …). False for everything in an app
     * older than the feature list. The hardware of the gateway shows in
     * info().capabilities.
     */
    supports(feature: Feature | `link-${Feature}` | 'link'): boolean;
    /** The requires.host names the app lists, such as 'link-tls'; [] in an older app. */
    readonly features: string[];
    info(): Promise<Info>;
    /** n (1 to 1024) bytes from the app's secure random generator; needs no channel. */
    random(n: number): Promise<Uint8Array>;
    /**
     * A vendor login in the system browser. `url`: https; `redirect`:
     * http://127.0.0.1:<port>/<path> or http://localhost:<port>/<path>, port
     * 1024–65535; `timeout`: milliseconds, at most 900000 (default 300000).
     * Always offer to paste the address too. Needs `supports('authorize')`.
     */
    authorize(options: { url: string; redirect?: string; timeout?: number }): Promise<Authorization>;
    /**
     * Errors of a TLS handshake arrive in onError with the code `tls_certificate` or `tls_handshake`;
     * an app without TLS (`supports('tls')` false) gives `unsupported` before anything is sent.
     */
    tcp(host: string, port: number, options?: { tls?: boolean | 'verify' | 'insecure' | TlsOptions }): TcpSocket;
    /**
     * `listen`: 'group:port' of an IPv4 multicast group (224.0.0.0/4). The
     * channel then only receives what is sent to that group (send() throws
     * `bad_request`); through a gateway the source is '0.0.0.0' port 0.
     * Needs `requires.host: ["link-multicast"]`; an older app fails with
     * `unsupported`, a gateway without the capability `multicast` too.
     * `port`: bind that local UDP port (1–65535). `channel.port` is that port.
     * An older app, or a gateway whose datagram capability has no `bind`,
     * fails with `unsupported`; a port already taken fails with `busy`.
     * `listen` and `port` together fail with `bad_request`.
     */
    datagram(options?: { listen?: string; port?: number }): Promise<DatagramChannel>;
    /** The gateway's Bluetooth, or the phone's own on the local network (Android). */
    ble(): Promise<BleChannel>;
    serial: Serial;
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
