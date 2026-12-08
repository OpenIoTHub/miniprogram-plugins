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

  /** Shaped like the TCPSocket of wx.createTCPSocket(). */
  interface TcpSocket {
    onConnect(listener: (result: {}) => void): void;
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

  interface Link {
    /** false when the launch context has no link; every call then fails with `unsupported`. */
    readonly available: boolean;
    readonly gateway: string;
    readonly lan: boolean;
    readonly network: Channel[];
    has(channel: Channel): boolean;
    info(): Promise<Info>;
    tcp(host: string, port: number): TcpSocket;
    datagram(): Promise<DatagramChannel>;
    /** `timeout` in milliseconds, 500 to 10000. */
    mdns(type: string, options?: { timeout?: number }): Promise<MdnsService[]>;
    config: Config & { device(id: string): Config };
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
