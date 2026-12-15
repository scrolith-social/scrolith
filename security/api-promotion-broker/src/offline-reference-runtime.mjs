import { createBrokerHttpServer } from './http-server.mjs';

const ROUTES = new Set(['prepare', 'execute', 'status']);
const FIXTURE_TOKEN = /^[A-Za-z0-9._~-]{16,128}$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

/**
 * Create a loopback-only integration harness for synthetic broker fixtures.
 * This deliberately accepts fixture tokens, not GitHub OIDC tokens, and wires
 * no Azure adapter or credential provider. It is not a production composition root.
 */
export function createOfflineReferenceRuntime({
  mode,
  service,
  fixtures,
  readiness = async () => true,
  logger = { warn() {} },
}) {
  if (mode !== 'offline-test') throw new Error('Offline reference runtime requires offline-test mode');
  if (!service || !['prepare', 'execute', 'status'].every(name => typeof service[name] === 'function')) {
    throw new TypeError('Offline reference service fixture is incomplete');
  }
  if (!Array.isArray(fixtures) || fixtures.length === 0) throw new TypeError('Offline token fixtures are required');

  const tokens = new Map();
  for (const fixture of fixtures) {
    if (!fixture || !FIXTURE_TOKEN.test(fixture.token) || !ROUTES.has(fixture.route) ||
        !fixture.context || typeof fixture.context !== 'object' || Array.isArray(fixture.context) ||
        Object.hasOwn(fixture.context, 'token') || Object.hasOwn(fixture.context, 'authorization')) {
      throw new TypeError('Offline token fixture is invalid');
    }
    if (tokens.has(fixture.token)) throw new TypeError('Offline token fixture is duplicated');
    tokens.set(fixture.token, Object.freeze({ route: fixture.route, context: Object.freeze({ ...fixture.context }) }));
  }

  const oidcVerifier = async (token, route) => {
    const fixture = tokens.get(token);
    if (!fixture || fixture.route !== route) throw new Error('OFFLINE_FIXTURE_REJECTED');
    return fixture.context;
  };
  const server = createBrokerHttpServer({ service, oidcVerifier, readiness, logger });

  return Object.freeze({
    async listen({ host = '127.0.0.1', port = 0 } = {}) {
      if (!LOOPBACK_HOSTS.has(host)) throw new Error('Offline reference runtime binds to loopback only');
      if (!Number.isSafeInteger(port) || port < 0 || port > 65535) throw new TypeError('Offline port is invalid');
      await new Promise((resolve, reject) => {
        const onError = error => { server.off('listening', resolve); reject(error); };
        server.once('error', onError);
        server.once('listening', () => { server.off('error', onError); resolve(); });
        server.listen(port, host);
      });
      const address = server.address();
      return Object.freeze({ host: address.address, port: address.port, family: address.family });
    },
    async close() {
      if (!server.listening) return;
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  });
}
