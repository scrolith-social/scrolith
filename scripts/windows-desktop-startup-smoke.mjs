import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { extname, resolve, sep } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

const mime = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'], ['.svg', 'image/svg+xml'], ['.png', 'image/png'],
  ['.woff2', 'font/woff2'], ['.ico', 'image/x-icon'], ['.json', 'application/json; charset=utf-8'],
]);

async function findFreePort() {
  const server = net.createServer();
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const { port } = server.address();
  await new Promise((resolveClose) => server.close(resolveClose));
  return port;
}

async function waitForPage(debugPort, appProcess, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (appProcess.exitCode !== null) throw new Error('packaged desktop process exited before renderer readiness');
    try {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(1500) });
      if (response.ok) {
        const targets = await response.json();
        const page = targets.find((target) => target.type === 'page' && target.url.startsWith('http://scrolith.com:'));
        if (page) return page;
      }
    } catch { /* the packaged process may still be starting */ }
    await delay(500);
  }
  throw new Error('packaged renderer did not become ready on the loopback test page');
}

async function inspectRenderer(webSocketUrl, timeoutMs = 30_000) {
  const socket = new WebSocket(webSocketUrl);
  await new Promise((resolveOpen, reject) => {
    const timeout = setTimeout(() => reject(new Error('renderer debugging connection timed out')), 10_000);
    socket.addEventListener('open', resolveOpen, { once: true });
    socket.addEventListener('open', () => clearTimeout(timeout), { once: true });
    socket.addEventListener('error', () => {
      clearTimeout(timeout);
      reject(new Error('renderer debugging connection failed'));
    }, { once: true });
  });
  try {
    let nextId = 0;
    const evaluate = (expression) => new Promise((resolveResult, reject) => {
      const id = ++nextId;
      const timeout = setTimeout(() => {
        socket.removeEventListener('message', onMessage);
        reject(new Error('renderer inspection timed out'));
      }, 10_000);
      const onMessage = (event) => {
        let message;
        try { message = JSON.parse(String(event.data)); } catch { return; }
        if (message.id !== id) return;
        clearTimeout(timeout);
        socket.removeEventListener('message', onMessage);
        if (message.error) reject(new Error('renderer inspection command was rejected'));
        else resolveResult(message.result?.result?.value);
      };
      socket.addEventListener('message', onMessage);
      socket.send(JSON.stringify({
        id,
        method: 'Runtime.evaluate',
        params: { expression, returnByValue: true },
      }));
    });

    const deadline = Date.now() + timeoutMs;
    let result;
    while (Date.now() < deadline) {
      result = await evaluate(`({title:document.title,host:location.hostname,root:!!document.querySelector('#root'),rootChildren:document.querySelector('#root')?.children.length||0,scriptCount:[...document.scripts].filter(s=>s.src).length,localScripts:[...document.scripts].filter(s=>s.src).every(s=>new URL(s.src).hostname==='scrolith.com'),localStyles:[...document.querySelectorAll('link[rel="stylesheet"][href]')].every(s=>new URL(s.href).hostname==='scrolith.com')})`);
      if (result?.root && result.rootChildren > 0 && result.scriptCount > 0 && result.localScripts && result.localStyles) return result;
      await delay(250);
    }
    assert.ok(result?.root, 'renderer root element must load');
    assert.ok(result.rootChildren > 0, 'renderer application must hydrate into the root');
    assert.ok(result.scriptCount > 0, 'renderer must load its packaged JavaScript');
    assert.equal(result.localScripts, true, 'renderer scripts must come from the loopback host mapping');
    assert.equal(result.localStyles, true, 'renderer stylesheets must come from the loopback host mapping');
    assert.equal(result.host, 'scrolith.com', 'renderer must use the loopback-mapped host');
    return result;
  } finally {
    socket.close();
  }
}

async function stopPackagedProcess(appProcess) {
  if (!appProcess || appProcess.exitCode !== null || appProcess.signalCode !== null) return true;
  if (process.platform === 'win32' && appProcess.pid) {
    const result = spawnSync('taskkill.exe', ['/PID', String(appProcess.pid), '/T', '/F'], {
      encoding: 'utf8', windowsHide: true, timeout: 10_000,
    });
    if (result.error && result.error.code !== 'ESRCH') {
      // Fall through to the direct child termination and bounded exit wait.
    }
  }
  if (appProcess.exitCode !== null || appProcess.signalCode !== null) return true;
  if (appProcess.exitCode === null && appProcess.signalCode === null) appProcess.kill();
  await Promise.race([
    new Promise((resolveExit) => appProcess.once('exit', resolveExit)),
    delay(10_000),
  ]);
  return appProcess.exitCode !== null || appProcess.signalCode !== null;
}

async function main() {
  if (process.platform !== 'win32') throw new Error('desktop startup smoke is Windows-runner only');
  const [executablePath, distPath] = process.argv.slice(2);
  if (!executablePath || !distPath) throw new Error('usage: windows-desktop-startup-smoke.mjs <packaged-exe> <frontend-dist>');
  const executable = resolve(executablePath);
  const rendererRoot = resolve(distPath);
  assert.ok((await stat(executable)).isFile(), 'packaged executable must exist');
  const server = http.createServer(async (request, response) => {
    if (!['scrolith.com', `scrolith.com:${server.address().port}`].includes(request.headers.host)) {
      response.writeHead(403).end();
      return;
    }
    let decoded;
    try { decoded = decodeURIComponent(new URL(request.url ?? '/', 'http://scrolith.com').pathname); }
    catch { response.writeHead(400).end(); return; }
    const candidate = resolve(rendererRoot, `.${decoded}`);
    if (candidate !== rendererRoot && !candidate.startsWith(`${rendererRoot}${sep}`)) {
      response.writeHead(400).end();
      return;
    }
    let file = candidate;
    try {
      if ((await stat(file)).isDirectory()) file = resolve(file, 'index.html');
      const body = await (await import('node:fs/promises')).readFile(file);
      response.writeHead(200, { 'content-type': mime.get(extname(file)) ?? 'application/octet-stream', 'cache-control': 'no-store' });
      response.end(body);
    } catch {
      try {
        const body = await (await import('node:fs/promises')).readFile(resolve(rendererRoot, 'index.html'));
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        response.end(body);
      } catch { response.writeHead(404).end(); }
    }
  });
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });

  const profile = await mkdtemp(`${tmpdir()}\\scrolith-desktop-smoke-`);
  const debugPort = await findFreePort();
  const port = server.address().port;
  let appProcess;
  let appStopped = true;
  try {
    appProcess = spawn(executable, [
      '--host-resolver-rules=MAP scrolith.com 127.0.0.1, MAP * ~NOTFOUND',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--disable-gpu',
    ], {
      windowsHide: true,
      stdio: 'ignore',
      env: {
        ...process.env,
        SCROLITH_DESKTOP_URL: `http://scrolith.com:${port}/`,
        SCROLITH_DISABLE_AUTO_UPDATE: '1',
        SCROLITH_DEBUG_DESKTOP: '0',
      },
    });
    const target = await waitForPage(debugPort, appProcess);
    const renderer = await inspectRenderer(target.webSocketDebuggerUrl);
    console.log(`windows_desktop_startup=pass renderer_root=${renderer.root} root_children=${renderer.rootChildren} script_count=${renderer.scriptCount} loopback_host_only=true remote_hosts_blocked=true auto_update=disabled`);
  } finally {
    appStopped = await stopPackagedProcess(appProcess);
    await new Promise((resolveClose) => server.close(resolveClose));
    if (appStopped) await rm(profile, { recursive: true, force: true });
    else console.error('desktop_smoke_profile_cleanup=deferred_to_ephemeral_runner because packaged process remained alive');
  }
  if (!appStopped) throw new Error('packaged desktop process did not stop; its runner-temporary profile was preserved');
}

main().catch((error) => {
  console.error(`windows_desktop_startup=fail ${error.message}`);
  process.exitCode = 1;
});
