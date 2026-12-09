import net from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const PING = Buffer.from('*1\r\n$4\r\nPING\r\n');
const PONG = Buffer.from('+PONG\r\n');

function probeError(code) {
  const error = new Error('loopback Redis probe failed');
  error.code = code;
  return error;
}

export function isLoopbackRedisHost(host) {
  if (typeof host !== 'string') return false;
  const normalized = host.toLowerCase();
  if (normalized === 'localhost' || normalized === '::1') return true;
  return net.isIP(normalized) === 4 && Number(normalized.split('.')[0]) === 127;
}

export async function probeLoopbackRedis({ host, port, timeoutMs = 2000 }) {
  if (!isLoopbackRedisHost(host)) throw probeError('non_loopback_host');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw probeError('invalid_port');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000) {
    throw probeError('invalid_timeout');
  }

  return new Promise((resolvePromise, rejectPromise) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    let response = Buffer.alloc(0);
    const timeout = setTimeout(() => finish('timeout'), timeoutMs);

    function finish(errorCode) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      socket.destroy();
      if (errorCode) rejectPromise(probeError(errorCode));
      else resolvePromise('PONG');
    }

    socket.once('connect', () => socket.write(PING));
    socket.on('data', (chunk) => {
      response = Buffer.concat([response, chunk]);
      if (response.length > 64) return finish('invalid_response');
      if (response.length >= PONG.length) {
        if (response.equals(PONG)) finish();
        else if (response.includes(Buffer.from('\r\n'))) finish('invalid_response');
      }
    });
    socket.once('error', () => finish('unavailable'));
    socket.once('end', () => finish('unavailable'));
  });
}

function parseArguments(args) {
  const values = new Map();
  for (let index = 0; index < args.length; index += 1) {
    const name = args[index];
    if (!['--host', '--port'].includes(name) || values.has(name) || !args[index + 1]) {
      throw probeError('invalid_arguments');
    }
    values.set(name, args[++index]);
  }
  const portText = values.get('--port');
  if (!values.has('--host') || !portText || !/^\d{1,5}$/.test(portText)) {
    throw probeError('invalid_arguments');
  }
  return { host: values.get('--host'), port: Number(portText) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await probeLoopbackRedis(parseArguments(process.argv.slice(2)));
    process.stdout.write('redis_probe=pass response=PONG\n');
  } catch (error) {
    const reason = typeof error?.code === 'string' ? error.code : 'unknown';
    process.stderr.write(`redis_probe=fail reason=${reason}\n`);
    process.exitCode = 1;
  }
}
