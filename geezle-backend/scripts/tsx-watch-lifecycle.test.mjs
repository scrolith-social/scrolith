import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tsxCli = resolve(backendRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const delay = (milliseconds) => new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));

async function reserveLoopbackPort() {
  const server = createServer();
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const { port } = server.address();
  await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
  return port;
}

async function waitForBody(port, expectedBody, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(500) });
      if (response.ok && await response.text() === expectedBody) return;
    } catch {
      // The watcher is allowed time to start or restart its child process.
    }
    await delay(150);
  }
  throw new Error(`tsx watch did not serve the expected ${expectedBody} response`);
}

async function waitForPortClosed(port, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(300) });
    } catch {
      return;
    }
    await delay(100);
  }
  throw new Error('tsx watch shutdown left its loopback listener open');
}

function signalProcessTree(child, force = false) {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    if (!force) {
      child.kill('SIGTERM');
      return;
    }
    const result = spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10000
    });
    if (result.status !== 0 && child.exitCode === null) throw new Error('task-owned tsx process tree cleanup failed');
    return;
  }
  try {
    process.kill(force ? -child.pid : -child.pid, force ? 'SIGKILL' : 'SIGTERM');
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

test('tsx watch restarts its server on source edits and releases the port on shutdown', {
  timeout: 45000,
  skip: process.platform === 'win32' ? 'watcher process-tree shutdown is validated on Linux; Windows install/build is covered separately' : false
}, async () => {
  const tempRoot = await mkdtemp(join(os.tmpdir(), 'scrolith-tsx-watch-'));
  const port = await reserveLoopbackPort();
  const entry = join(tempRoot, 'watch-server.ts');
  const source = (version) => `
    import { createServer } from 'node:http';
    const version: string = '${version}';
    const server = createServer((_request, response) => response.end(version));
    server.listen(Number(process.env.SCROLITH_WATCH_TEST_PORT), '127.0.0.1');
  `;
  await writeFile(entry, source('first'), 'utf8');

  const env = {
    PATH: process.env.PATH ?? '',
    CI: 'true',
    NODE_ENV: 'test',
    SCROLITH_WATCH_TEST_PORT: String(port),
    ...(process.env.TEMP ? { TEMP: process.env.TEMP } : {}),
    ...(process.env.TMP ? { TMP: process.env.TMP } : {}),
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {})
  };
  const child = spawn(process.execPath, [tsxCli, 'watch', '--clear-screen=false', entry], {
    cwd: backendRoot,
    env,
    stdio: 'ignore',
    detached: true,
    windowsHide: true
  });

  try {
    await waitForBody(port, 'first');
    await delay(300);
    await writeFile(entry, source('second-version'), 'utf8');
    await waitForBody(port, 'second-version');
    assert.equal(child.exitCode, null, 'tsx watch parent remains alive after restarting its child');

    signalProcessTree(child);
    await waitForPortClosed(port);
    await Promise.race([
      new Promise((resolveExit) => child.once('exit', resolveExit)),
      delay(8000).then(() => { throw new Error('tsx watch parent did not exit after SIGTERM'); })
    ]);
  } finally {
    if (child.exitCode === null) signalProcessTree(child, true);
    await rm(tempRoot, { recursive: true, force: true });
  }
});
