import { chmod, mkdir, open, readFile, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PRODUCTION_REGISTRY_HOST = 'scrolithprodsea2026.azurecr.io';
export const INSPECTOR_STAGING_REGISTRY_HOST = 'scrolithinspstg20261129.azurecr.io';
export const KYC_CANDIDATE_REGISTRY_HOST = 'scrolithkycpr179cand20261203.azurecr.io';
export const ACR_AUTH_FAILURE = 'Direct ACR OAuth authentication failed; credential and response details withheld.';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACR_AUTH_USERNAME = '00000000-0000-0000-0000-000000000000';
const APPROVED_REGISTRY_HOSTS = new Set([
  PRODUCTION_REGISTRY_HOST,
  INSPECTOR_STAGING_REGISTRY_HOST,
  KYC_CANDIDATE_REGISTRY_HOST
]);

function validateExchangeInputs({ registryHost, tenantId, accessToken, fetchImpl }) {
  if (!APPROVED_REGISTRY_HOSTS.has(registryHost)) {
    throw new Error('Registry host is not pinned for an approved workflow.');
  }
  if (typeof tenantId !== 'string' || !UUID_PATTERN.test(tenantId)) {
    throw new Error('Tenant identifier is missing or invalid.');
  }
  if (typeof accessToken !== 'string' || accessToken.length === 0 || /\s/.test(accessToken)) {
    throw new Error('Entra access token file is empty or malformed.');
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('HTTPS request implementation is unavailable.');
  }
}

export async function exchangeAcrRefreshToken({
  registryHost,
  tenantId,
  accessToken,
  fetchImpl = globalThis.fetch,
}) {
  validateExchangeInputs({ registryHost, tenantId, accessToken, fetchImpl });

  const form = new URLSearchParams({
    grant_type: 'access_token',
    service: registryHost,
    tenant: tenantId,
    access_token: accessToken,
  });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  try {
    let response;
    try {
      response = await fetchImpl(`https://${registryHost}/oauth2/exchange`, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        signal: controller.signal,
      });
    } catch {
      throw new Error('ACR OAuth exchange request failed; response details withheld.');
    }

    if (!response?.ok) {
      throw new Error('ACR OAuth exchange was rejected; response details withheld.');
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new Error('ACR OAuth exchange returned an invalid response; details withheld.');
    }

    if (typeof payload?.refresh_token !== 'string'
        || payload.refresh_token.length === 0
        || /\s/.test(payload.refresh_token)) {
      throw new Error('ACR OAuth exchange returned no valid refresh token; details withheld.');
    }
    return payload.refresh_token;
  } finally {
    clearTimeout(timeout);
  }
}
async function writeSkopeoAuthFile({ authFile, registryHost, refreshToken }) {
  if (typeof authFile !== 'string' || authFile.length === 0) {
    throw new Error('Temporary auth-file path is missing.');
  }
  const directory = dirname(authFile);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);

  const auth = Buffer.from(`${ACR_AUTH_USERNAME}:${refreshToken}`, 'utf8').toString('base64');
  const content = `${JSON.stringify({ auths: { [registryHost]: { auth } } })}\n`;
  const handle = await open(authFile, 'wx', 0o600);
  try {
    await handle.writeFile(content, { encoding: 'utf8' });
    await handle.sync();
  } finally {
    await handle.close();
  }
  await chmod(authFile, 0o600);
}

export async function prepareSkopeoAuthFile({
  registryHost,
  tenantId,
  tokenFile,
  authFile,
  fetchImpl = globalThis.fetch,
  logger = console,
}) {
  let complete = false;
  try {
    if (typeof tokenFile !== 'string' || tokenFile.length === 0) {
      throw new Error('Temporary token-file path is missing.');
    }
    const accessToken = (await readFile(tokenFile, 'utf8')).trim();
    const refreshToken = await exchangeAcrRefreshToken({
      registryHost,
      tenantId,
      accessToken,
      fetchImpl,
    });
    await writeSkopeoAuthFile({ authFile, registryHost, refreshToken });
    await rm(tokenFile, { force: true });
    complete = true;
    logger.info('Direct ACR OAuth exchange completed; credential values were not logged.');
    return authFile;
  } catch {
    if (typeof authFile === 'string' && authFile.length > 0) {
      await rm(authFile, { force: true }).catch(() => {});
    }
    logger.error(ACR_AUTH_FAILURE);
    throw new Error(ACR_AUTH_FAILURE);
  } finally {
    if (typeof tokenFile === 'string' && tokenFile.length > 0) {
      await rm(tokenFile, { force: true });
    }
    if (!complete && typeof authFile === 'string' && authFile.length > 0) {
      await rm(authFile, { force: true });
    }
  }
}

export async function cleanupAcrAuthFiles(...paths) {
  for (const path of paths) {
    if (typeof path === 'string' && path.length > 0) {
      await rm(path, { force: true });
    }
  }
}

async function main() {
  await prepareSkopeoAuthFile({
    registryHost: process.env.REGISTRY_HOST,
    tenantId: process.env.AZURE_TENANT_ID,
    tokenFile: process.env.ACR_ENTRA_TOKEN_FILE,
    authFile: process.env.ACR_AUTH_FILE,
  });
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  main().catch(() => {
    process.exitCode = 1;
  });
}
