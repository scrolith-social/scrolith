import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  ACR_AUTH_FAILURE,
  INSPECTOR_STAGING_REGISTRY_HOST,
  KYC_CANDIDATE_REGISTRY_HOST,
  PRODUCTION_REGISTRY_HOST,
  cleanupAcrAuthFiles,
  prepareSkopeoAuthFile,
} from './production-inspector-acr-auth.mjs';

const tenantId = '3d2dc6a0-4ad4-4fa4-8c11-7a26b6bc99e5';
const accessToken = 'synthetic-entra-access-token-never-log';
const refreshToken = 'synthetic-acr-refresh-token-never-log';

async function makeFiles(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'scrolith-acr-auth-test-'));
  t.after(async () => rm(directory, { recursive: true, force: true }));
  return {
    directory,
    tokenFile: path.join(directory, 'entra-token'),
    authFile: path.join(directory, 'private-auth', 'config.json'),
  };
}

function createLogger() {
  const messages = [];
  return {
    messages,
    logger: {
      info: (message) => messages.push(String(message)),
      error: (message) => messages.push(String(message)),
    },
  };
}

async function assertMissing(filePath) {
  await assert.rejects(stat(filePath), { code: 'ENOENT' });
}

test('uses the documented URL-encoded ACR OAuth exchange and creates a private Skopeo auth file', async (t) => {
  const files = await makeFiles(t);
  const { logger, messages } = createLogger();
  await writeFile(files.tokenFile, `${accessToken}\n`, { mode: 0o600 });
  let request;

  const result = await prepareSkopeoAuthFile({
    registryHost: PRODUCTION_REGISTRY_HOST,
    tenantId,
    ...files,
    logger,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, json: async () => ({ refresh_token: refreshToken }) };
    },
  });

  assert.equal(request.url, `https://${PRODUCTION_REGISTRY_HOST}/oauth2/exchange`);
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.redirect, 'error');
  assert.equal(request.options.headers['content-type'], 'application/x-www-form-urlencoded');
  const form = new URLSearchParams(request.options.body);
  assert.equal(form.get('grant_type'), 'access_token');
  assert.equal(form.get('service'), PRODUCTION_REGISTRY_HOST);
  assert.equal(form.get('tenant'), tenantId);
  assert.equal(form.get('access_token'), accessToken);
  assert.equal(result, files.authFile);

  const config = JSON.parse(await readFile(files.authFile, 'utf8'));
  const decodedAuth = Buffer.from(config.auths[PRODUCTION_REGISTRY_HOST].auth, 'base64').toString('utf8');
  assert.equal(decodedAuth, `00000000-0000-0000-0000-000000000000:${refreshToken}`);
  const authStat = await stat(files.authFile);
  if (process.platform === 'win32') {
    assert.equal(authStat.mode & 0o600, 0o600);
  } else {
    assert.equal(authStat.mode & 0o777, 0o600);
  }
  assert.deepEqual(await readdir(path.dirname(files.authFile)), ['config.json']);
  assert.ok(!messages.join('\n').includes(accessToken));
  assert.ok(!messages.join('\n').includes(refreshToken));
  await assertMissing(files.tokenFile);

  await cleanupAcrAuthFiles(files.authFile);
  await assertMissing(files.authFile);
});

test('supports the exact source-pinned inspector staging registry through the same OAuth helper', async (t) => {
  const files = await makeFiles(t);
  const { logger } = createLogger();
  await writeFile(files.tokenFile, accessToken, { mode: 0o600 });
  let requestUrl;

  await prepareSkopeoAuthFile({
    registryHost: INSPECTOR_STAGING_REGISTRY_HOST,
    tenantId,
    ...files,
    logger,
    fetchImpl: async (url) => {
      requestUrl = url;
      return { ok: true, json: async () => ({ refresh_token: refreshToken }) };
    },
  });

  assert.equal(requestUrl, `https://${INSPECTOR_STAGING_REGISTRY_HOST}/oauth2/exchange`);
  const config = JSON.parse(await readFile(files.authFile, 'utf8'));
  assert.deepEqual(Object.keys(config.auths), [INSPECTOR_STAGING_REGISTRY_HOST]);
  await assertMissing(files.tokenFile);
});

test('supports only the exact KYC candidate registry host through the protected candidate publisher path', async (t) => {
  const files = await makeFiles(t);
  const { logger } = createLogger();
  await writeFile(files.tokenFile, accessToken, { mode: 0o600 });
  let requestUrl;

  await prepareSkopeoAuthFile({
    registryHost: KYC_CANDIDATE_REGISTRY_HOST,
    tenantId,
    ...files,
    logger,
    fetchImpl: async (url) => {
      requestUrl = url;
      return { ok: true, json: async () => ({ refresh_token: refreshToken }) };
    },
  });

  assert.equal(requestUrl, `https://${KYC_CANDIDATE_REGISTRY_HOST}/oauth2/exchange`);
  const config = JSON.parse(await readFile(files.authFile, 'utf8'));
  assert.deepEqual(Object.keys(config.auths), [KYC_CANDIDATE_REGISTRY_HOST]);
  await assertMissing(files.tokenFile);
});

test('rejects an HTTP exchange failure without reading or logging the response body and cleans token files', async (t) => {
  const files = await makeFiles(t);
  const { logger, messages } = createLogger();
  await writeFile(files.tokenFile, accessToken, { mode: 0o600 });
  let responseBodyRead = false;

  await assert.rejects(
    prepareSkopeoAuthFile({
      registryHost: PRODUCTION_REGISTRY_HOST,
      tenantId,
      ...files,
      logger,
      fetchImpl: async () => ({
        ok: false,
        status: 401,
        json: async () => {
          responseBodyRead = true;
          throw new Error(`reflected ${accessToken} ${refreshToken}`);
        },
      }),
    }),
    (error) => {
      assert.equal(error.message, ACR_AUTH_FAILURE);
      assert.ok(!error.message.includes(accessToken));
      assert.ok(!error.message.includes(refreshToken));
      return true;
    },
  );

  assert.equal(responseBodyRead, false);
  assert.ok(!messages.join('\n').includes(accessToken));
  assert.ok(!messages.join('\n').includes(refreshToken));
  await assertMissing(files.tokenFile);
  await assertMissing(files.authFile);
});

test('masks transport errors and rejects redirects without leaking token material', async (t) => {
  const files = await makeFiles(t);
  const { logger, messages } = createLogger();
  await writeFile(files.tokenFile, accessToken, { mode: 0o600 });

  await assert.rejects(
    prepareSkopeoAuthFile({
      registryHost: PRODUCTION_REGISTRY_HOST,
      tenantId,
      ...files,
      logger,
      fetchImpl: async (_url, options) => {
        assert.equal(options.redirect, 'error');
        throw new Error(`transport diagnostic included ${accessToken} and ${refreshToken}`);
      },
    }),
    (error) => {
      assert.equal(error.message, ACR_AUTH_FAILURE);
      return true;
    },
  );

  assert.ok(!messages.join('\n').includes(accessToken));
  assert.ok(!messages.join('\n').includes(refreshToken));
  await assertMissing(files.tokenFile);
  await assertMissing(files.authFile);
});

test('rejects malformed exchange responses and a non-pinned registry host', async (t) => {
  const malformedFiles = await makeFiles(t);
  const malformedLogs = createLogger();
  await writeFile(malformedFiles.tokenFile, accessToken, { mode: 0o600 });
  await assert.rejects(
    prepareSkopeoAuthFile({
      registryHost: PRODUCTION_REGISTRY_HOST,
      tenantId,
      ...malformedFiles,
      logger: malformedLogs.logger,
      fetchImpl: async () => ({ ok: true, json: async () => ({ access_token: refreshToken }) }),
    }),
    { message: ACR_AUTH_FAILURE },
  );

  const wrongHostFiles = await makeFiles(t);
  const wrongHostLogs = createLogger();
  await writeFile(wrongHostFiles.tokenFile, accessToken, { mode: 0o600 });
  await assert.rejects(
    prepareSkopeoAuthFile({
      registryHost: 'unapproved.example',
      tenantId,
      ...wrongHostFiles,
      logger: wrongHostLogs.logger,
      fetchImpl: async () => {
        throw new Error('Network must not be called for an unpinned host.');
      },
    }),
    { message: ACR_AUTH_FAILURE },
  );
  assert.ok(!wrongHostLogs.messages.join('\n').includes(accessToken));
  await assertMissing(malformedFiles.tokenFile);
  await assertMissing(wrongHostFiles.tokenFile);
  await assertMissing(malformedFiles.authFile);
  await assertMissing(wrongHostFiles.authFile);
});
