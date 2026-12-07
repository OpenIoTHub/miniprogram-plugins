// Compiles a mini program with the Dimina compiler (dmcc of @dimina/compiler).
// dmcc runs in a child process: it keeps a worker pool and prints progress
// that the tools only show when the compilation fails.

import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The Node.js version the compiler requires. */
export const MIN_NODE = [22, 22, 3];

/** The command-line entry of dmcc. */
export const DMCC = fileURLToPath(new URL('bin/index.js', import.meta.resolve('@dimina/compiler')));

/** Whether this Node.js can run the compiler; otherwise a message that says what to install. */
export function nodeProblem(version = process.versions.node) {
  const parts = version.split('.').map(Number);
  for (let i = 0; i < MIN_NODE.length; i += 1) {
    if (parts[i] > MIN_NODE[i]) return null;
    if (parts[i] < MIN_NODE[i]) {
      return `the Dimina compiler needs Node.js ${MIN_NODE.join('.')} or later; this is ${version}`;
    }
  }
  return null;
}

/**
 * Runs `dmcc build -c <directory> -s <target>`: the output goes to
 * `<target>/<appId>/`. Resolves to `{ ok, log }`; `log` is what dmcc printed.
 */
export function runDmcc(directory, target) {
  const problem = nodeProblem();
  if (problem) return Promise.resolve({ ok: false, log: problem });
  return new Promise((done) => {
    const child = spawn(
      process.execPath,
      [DMCC, 'build', '-c', resolve(directory), '-s', resolve(target)],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    let log = '';
    const keep = (bytes) => {
      log = (log + bytes).slice(-16384);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.once('error', (error) => done({ ok: false, log: `${log}${error.message}` }));
    child.once('close', (code) => done({ ok: code === 0, log }));
  });
}

/**
 * Compiles `directory` into a new temporary directory. Resolves to
 * `{ ok, log, output, dispose }`: `output` is `<temp>/<appId>` and `dispose`
 * removes the temporary directory.
 */
export async function compile(directory, appId) {
  const target = await mkdtemp(join(tmpdir(), 'oih-dmcc-'));
  const dispose = () => rm(target, { recursive: true, force: true });
  const { ok, log } = await runDmcc(directory, target);
  return { ok, log: log.trim(), output: join(target, appId), dispose };
}
