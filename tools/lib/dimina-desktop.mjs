// Drives the Dimina Desktop runtime (`--sdk-host`) the way Dimina's own Node.js
// SDK does: the first line on stdout is the handshake with the address and
// token of the control API; every call is an authenticated HTTP request that
// answers `{ value }` or `{ error }`. Mini programs are read from
// `<packagesDir>/<appId>/main/`, where dmcc writes them.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { createInterface } from 'node:readline';

/** The environment variable that names the runtime executable. */
export const RUNTIME_VARIABLE = 'DIMINA_RUNTIME';

/** Checks the handshake line of the runtime; returns `{ base, token }`. */
export function parseHandshake(line) {
  let hello;
  try {
    hello = JSON.parse(line);
  } catch {
    throw new Error('the Dimina runtime did not start with a handshake');
  }
  const base = new URL(hello?.baseUrl ?? 'invalid:');
  if (
    hello.protocol !== 1 ||
    base.protocol !== 'http:' ||
    base.hostname !== '127.0.0.1' ||
    !base.pathname.endsWith('/sdk/control/') ||
    !/^[a-f0-9]{48}$/.test(hello.token ?? '')
  ) {
    throw new Error('the Dimina runtime speaks a protocol these tools do not know');
  }
  return { base, token: hello.token };
}

export class DiminaDesktop {
  #child;
  #base;
  #token;
  #exit;
  #stopped = false;

  /**
   * Starts the runtime. All paths must be absolute. `onLog` receives what the
   * runtime prints on stderr.
   */
  static async start({ runtimePath, packagesDir, dataDir, onLog, startupTimeoutMs = 30000 }) {
    for (const [name, value] of Object.entries({ runtimePath, packagesDir, dataDir })) {
      if (!isAbsolute(value ?? '')) throw new Error(`${name} must be an absolute path`);
    }
    if (!existsSync(runtimePath)) throw new Error(`no Dimina runtime at ${runtimePath}`);
    const child = spawn(
      runtimePath,
      ['--sdk-host', '--packages-dir', packagesDir, '--data-dir', dataDir],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
    );
    const host = new DiminaDesktop();
    host.#child = child;
    host.#exit = new Promise((resolve) => child.once('exit', resolve));
    child.once('exit', () => {
      host.#stopped = true;
    });
    child.stdin.on('error', () => {});
    let diagnostics = '';
    child.stderr.on('data', (bytes) => {
      diagnostics = (diagnostics + bytes).slice(-4096);
      onLog?.(String(bytes));
    });
    const lines = createInterface({ input: child.stdout });
    // The handshake and a following native-call can share one stdout chunk.
    // The listener has to be in place before the first line is read, or
    // readline emits the rest of that chunk with nobody listening.
    lines.on('line', (next) => host.#native(next));
    try {
      const line = await new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('the Dimina runtime did not start in time')),
          startupTimeoutMs,
        );
        const fail = (error) => {
          clearTimeout(timer);
          reject(error);
        };
        child.once('error', fail);
        child.once('exit', (code) => fail(new Error(`the Dimina runtime exited (${code}): ${diagnostics}`)));
        lines.once('line', (first) => {
          clearTimeout(timer);
          resolve(first);
        });
      });
      const { base, token } = parseHandshake(line);
      host.#base = base;
      host.#token = token;
      child.once('exit', () => lines.close());
      return host;
    } catch (error) {
      child.kill('SIGKILL');
      lines.close();
      throw error;
    }
  }

  /** This host offers no native APIs: every call of the runtime is refused. */
  #native(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message?.type !== 'native-call' || this.#stopped) return;
    const answer = { type: 'native-result', id: message.id, error: 'unsupported' };
    this.#child.stdin.write(`${JSON.stringify(answer)}\n`);
  }

  async #call(method, payload, verb = 'POST', timeoutMs = 100000) {
    if (this.#stopped) throw new Error('the Dimina runtime is stopped');
    const response = await fetch(new URL(method, this.#base), {
      method: verb,
      headers: { Authorization: `Bearer ${this.#token}`, 'Content-Type': 'application/json' },
      body: verb === 'GET' ? undefined : JSON.stringify(payload ?? {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error(`invalid answer of the Dimina runtime (HTTP ${response.status})`);
    }
    if (!response.ok || result.error) throw new Error(result.error || `HTTP ${response.status}`);
    return result.value;
  }

  /** Opens a window of `appId` at `path` (a page with a query). Resolves to `{ id, appId, name }`. */
  open({ appId, path, name }) {
    return this.#call('open', { appId, path, name });
  }

  close(id) {
    return this.#call('close', { id });
  }

  closeAll() {
    return this.#call('closeAll');
  }

  /** The open windows: `[{ id, appId, name }]`. */
  windows() {
    return this.#call('windows', undefined, 'GET');
  }

  get stopped() {
    return this.#stopped;
  }

  /** Resolves when the runtime has exited. */
  get exited() {
    return this.#exit;
  }

  /** Closes every window and stops the runtime. */
  async dispose() {
    if (this.#stopped) return;
    try {
      await this.#call('closeAll', undefined, 'POST', 3000);
    } catch {
      // stopping anyway
    }
    this.#stopped = true;
    this.#child.stdin.end();
    const timer = setTimeout(() => this.#child.kill('SIGKILL'), 3000);
    try {
      await this.#exit;
    } finally {
      clearTimeout(timer);
    }
  }
}
