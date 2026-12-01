// The real app for the integration tests: `vite dev` (client, Worker and the
// room Durable Objects in workerd) on port 5199, so it never collides with a
// developer's `npm run dev` on 5173. Room state persists under .wrangler/state
// like a normal dev server; every test creates its own room, so state left by
// earlier runs cannot matter.
//
// This file is Vitest's globalSetup (setup / teardown below), which runs in
// Vitest's main process, while restartServer() is called from a test, which
// runs in a worker process. So the server is found through a PID file rather
// than a ChildProcess handle: whichever process started it, any other can stop
// it. The server runs in its own process group (vite and the workerd it
// spawns), stopping it signals the whole group, and the main process kills
// that group on exit should teardown never run.

import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PORT = 5199;
export const BASE_URL = `http://localhost:${PORT}`;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const VITE_BIN = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const WORK_DIR = join(ROOT, 'node_modules', '.tmp', 'integration');
const PID_FILE = join(WORK_DIR, 'server.pid');
export const LOG_FILE = join(WORK_DIR, 'server.log');

const START_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 10_000;

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

async function until(cond: () => boolean | Promise<boolean>, ms: number, every = 100): Promise<boolean> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await cond()) return true;
    if (Date.now() >= deadline) return false;
    await sleep(every);
  }
}

function readPid(): number | null {
  try {
    const pid = Number(readFileSync(PID_FILE, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

// Whether any process of the group led by `pid` is still there.
function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // already gone
  }
}

function canConnect(host: string): Promise<boolean> {
  return new Promise((done) => {
    const socket = createConnection({ host, port: PORT });
    const finish = (open: boolean) => {
      socket.destroy();
      done(open);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.setTimeout(1000, () => finish(false));
  });
}

// Vite binds `localhost`, which may be IPv4 or IPv6.
async function portInUse(): Promise<boolean> {
  const [v4, v6] = await Promise.all([canConnect('127.0.0.1'), canConnect('::1')]);
  return v4 || v6;
}

async function healthy(): Promise<boolean> {
  try {
    const res = await fetch(`${BASE_URL}/api/health`, { signal: AbortSignal.timeout(2000) });
    return res.ok && ((await res.json()) as { ok?: unknown }).ok === true;
  } catch {
    return false;
  }
}

// Starts `vite dev --port 5199 --strictPort` and resolves once /api/health
// answers. Refuses to start when something already listens on the port.
export async function startServer(): Promise<void> {
  const stale = readPid();
  if (stale !== null && !groupAlive(stale)) rmSync(PID_FILE, { force: true });
  if (await portInUse()) {
    throw new Error(`Port ${PORT} is already in use. Stop whatever listens there (lsof -i :${PORT}) and run the tests again.`);
  }

  mkdirSync(WORK_DIR, { recursive: true });
  const log = openSync(LOG_FILE, 'a');
  // The server's output goes to a file, not a pipe, so it does not depend on
  // the process that started it staying alive. --bypass-lock: Vite otherwise
  // refuses to run beside a developer's `npm run dev` for the same project
  // (and would stop them starting one while the tests run).
  const child = spawn(process.execPath, [VITE_BIN, 'dev', '--port', String(PORT), '--strictPort', '--bypass-lock'], {
    cwd: ROOT,
    detached: true,
    stdio: ['ignore', log, log],
  });
  closeSync(log);
  const status: { exit: string | null } = { exit: null };
  child.once('error', (error) => (status.exit = error.message));
  child.once('exit', (code, signal) => (status.exit = `exited with code ${code}, signal ${signal}`));
  if (child.pid === undefined) throw new Error(`could not start vite dev; see ${LOG_FILE}`);
  writeFileSync(PID_FILE, String(child.pid));
  child.unref();

  const ready = await until(async () => status.exit !== null || (await healthy()), START_TIMEOUT_MS, 200);
  if (status.exit !== null || !ready) {
    await stopServer();
    throw new Error(`vite dev did not start (${status.exit ?? 'timed out'}); see ${LOG_FILE}`);
  }
}

// Stops the server, whichever process started it, and waits until the port
// is free. Does nothing when no server was started.
export async function stopServer(): Promise<void> {
  const pid = readPid();
  if (pid === null) return;
  signalGroup(pid, 'SIGTERM');
  if (!(await until(() => !groupAlive(pid), STOP_TIMEOUT_MS))) {
    signalGroup(pid, 'SIGKILL');
    await until(() => !groupAlive(pid), STOP_TIMEOUT_MS);
  }
  rmSync(PID_FILE, { force: true });
  if (!(await until(async () => !(await portInUse()), STOP_TIMEOUT_MS))) {
    throw new Error(`port ${PORT} is still in use after stopping the server (lsof -i :${PORT})`);
  }
}

export async function restartServer(): Promise<void> {
  await stopServer();
  await startServer();
}

// The last resort if the main process exits without teardown.
function killNow(): void {
  const pid = readPid();
  if (pid === null) return;
  signalGroup(pid, 'SIGKILL');
  rmSync(PID_FILE, { force: true });
}

// Vitest globalSetup.
export async function setup(): Promise<void> {
  process.once('exit', killNow);
  mkdirSync(WORK_DIR, { recursive: true });
  writeFileSync(LOG_FILE, '');
  await startServer();
}

export async function teardown(): Promise<void> {
  await stopServer();
}
