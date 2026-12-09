import assert from 'node:assert/strict';
import net from 'node:net';
import { once } from 'node:events';
import test from 'node:test';
import { isLoopbackRedisHost, probeLoopbackRedis } from './probe-loopback-redis.mjs';

async function startServer(t, onConnection) {
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    onConnection(socket);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const close = () => new Promise((resolve) => {
    for (const socket of sockets) socket.destroy();
    if (!server.listening) return resolve();
    server.close(() => resolve());
  });
  t.after(close);
  return { server, port: server.address().port, close };
}

test('accepts only a Redis PONG response from a loopback endpoint', async (t) => {
  const { port } = await startServer(t, (socket) => {
    socket.once('data', (data) => {
      assert.equal(data.toString(), '*1\r\n$4\r\nPING\r\n');
      socket.end('+PONG\r\n');
    });
  });
  assert.equal(await probeLoopbackRedis({ host: '127.0.0.1', port }), 'PONG');
});

test('rejects non-PONG RESP replies without exposing their contents', async (t) => {
  const { port } = await startServer(t, (socket) => {
    socket.once('data', () => socket.end('-ERR synthetic-private-detail\r\n'));
  });
  await assert.rejects(probeLoopbackRedis({ host: '127.0.0.1', port }), { code: 'invalid_response' });
});

test('rejects trailing RESP data after PONG', async (t) => {
  const { port } = await startServer(t, (socket) => {
    socket.once('data', () => socket.end('+PONG\r\n+EXTRA\r\n'));
  });
  await assert.rejects(probeLoopbackRedis({ host: '127.0.0.1', port }), { code: 'invalid_response' });
});

test('times out when a loopback Redis endpoint does not reply', async (t) => {
  const { port } = await startServer(t, () => {});
  await assert.rejects(
    probeLoopbackRedis({ host: '127.0.0.1', port, timeoutMs: 250 }),
    { code: 'timeout' },
  );
});

test('reports an unavailable loopback endpoint', async (t) => {
  const { port, close } = await startServer(t, () => {});
  await close();
  await assert.rejects(probeLoopbackRedis({ host: '127.0.0.1', port }), { code: 'unavailable' });
});

test('accepts the explicitly supported loopback host forms only', () => {
  for (const host of ['localhost', 'LOCALHOST', '127.0.0.1', '127.255.255.254', '::1']) {
    assert.equal(isLoopbackRedisHost(host), true, host);
  }
  for (const host of ['redis.example.invalid', '127.0.0.1.example', '0.0.0.0', '[::1]', '', null]) {
    assert.equal(isLoopbackRedisHost(host), false, String(host));
  }
});

test('rejects remote endpoints, malformed ports, and invalid timeout settings before connecting', async () => {
  await assert.rejects(
    probeLoopbackRedis({ host: 'redis.example.invalid', port: 6379 }),
    { code: 'non_loopback_host' },
  );
  await assert.rejects(probeLoopbackRedis({ host: '127.0.0.1', port: 65536 }), { code: 'invalid_port' });
  await assert.rejects(probeLoopbackRedis({ host: '127.0.0.1', port: 6379, timeoutMs: 0 }), { code: 'invalid_timeout' });
});
