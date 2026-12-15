import { createSign } from 'node:crypto';

const API = 'https://api.github.com';
const REPOSITORY = 'scrolith-social/scrolith';
const APPROVAL_ENVS = new Set(['production-api-prepare', 'production-api-promotion', 'production-api-status']);
const MAX_ARTIFACT_BYTES = 512 * 1024 * 1024;

function encode(value) { return Buffer.from(JSON.stringify(value)).toString('base64url'); }

function appJwt({ appId, privateKeyPem, now = Date.now() }) {
  if (!/^[1-9][0-9]{0,17}$/.test(String(appId)) || typeof privateKeyPem !== 'string' ||
      !privateKeyPem.includes('BEGIN') || !privateKeyPem.includes('PRIVATE KEY')) {
    throw new Error('GitHub App signing configuration is invalid');
  }
  const seconds = Math.floor(now / 1000);
  const unsigned = encode({ alg: 'RS256', typ: 'JWT' }) + '.' + encode({
    iat: seconds - 30,
    exp: seconds + 8 * 60,
    iss: String(appId),
  });
  const signer = createSign('RSA-SHA256');
  signer.update(unsigned, 'ascii');
  signer.end();
  return unsigned + '.' + signer.sign(privateKeyPem, 'base64url');
}

/** Fixed-repository, read-only GitHub App client. Tokens are memory-only. */
export class GitHubReadClient {
  constructor({ appId, installationId, privateKeyPem, fetchImpl = fetch, clock = Date.now }) {
    if (!/^[1-9][0-9]{0,17}$/.test(String(installationId))) throw new Error('GitHub App installation is not pinned');
    this.appId = String(appId);
    this.installationId = String(installationId);
    this.privateKeyPem = privateKeyPem;
    this.fetch = fetchImpl;
    this.clock = clock;
    this.installationToken = null;
  }

  async #json(path, token, { method = 'GET', body } = {}) {
    if (!path.startsWith('/repos/' + REPOSITORY + '/') || path.includes('..') || path.includes('#')) {
      throw new Error('GitHub API path is outside the pinned repository');
    }
    let response;
    try {
      response = await this.fetch(API + path, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
        headers: {
          accept: 'application/vnd.github+json',
          authorization: 'Bearer ' + token,
          'x-github-api-version': '2022-11-28',
          'user-agent': 'scrolith-api-promotion-broker',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch { throw new Error('GitHub read request failed'); }
    if (!response.ok) throw new Error('GitHub read request was rejected');
    try { return await response.json(); } catch { throw new Error('GitHub response was malformed'); }
  }

  async #getToken() {
    if (this.installationToken && Date.parse(this.installationToken.expiresAt) - this.clock() > 120_000) {
      return this.installationToken.value;
    }
    const jwt = appJwt({ appId: this.appId, privateKeyPem: this.privateKeyPem, now: this.clock() });
    let response;
    try {
      response = await this.fetch(API + '/app/installations/' + this.installationId + '/access_tokens', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
        headers: {
          accept: 'application/vnd.github+json',
          authorization: 'Bearer ' + jwt,
          'x-github-api-version': '2022-11-28',
          'user-agent': 'scrolith-api-promotion-broker',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ repositories: ['scrolith'], permissions: { actions: 'read', deployments: 'read', metadata: 'read' } }),
      });
    } catch { throw new Error('GitHub App authentication failed'); }
    if (!response.ok) throw new Error('GitHub App authentication was rejected');
    let token;
    try { token = await response.json(); } catch { throw new Error('GitHub App response was malformed'); }
    if (typeof token?.token !== 'string' || token.token.length < 20 ||
        !Number.isFinite(Date.parse(token.expires_at)) || Date.parse(token.expires_at) <= this.clock() + 120_000) {
      throw new Error('GitHub App token response is invalid');
    }
    this.installationToken = { value: token.token, expiresAt: token.expires_at };
    return token.token;
  }

  async #read(path) { return this.#json(path, await this.#getToken()); }

  async getRunAttempt(runId, attempt) {
    if (!/^[1-9][0-9]{0,19}$/.test(String(runId)) || attempt !== 1) throw new Error('GitHub run identity is invalid');
    return this.#read('/repos/' + REPOSITORY + '/actions/runs/' + runId + '/attempts/' + attempt);
  }

  async listRunJobs(runId, attempt) {
    if (!/^[1-9][0-9]{0,19}$/.test(String(runId)) || attempt !== 1) throw new Error('GitHub run identity is invalid');
    const jobs = [];
    for (let page = 1; page <= 10; page++) {
      const result = await this.#read('/repos/' + REPOSITORY + '/actions/runs/' + runId + '/attempts/' + attempt + '/jobs?per_page=100&page=' + page);
      if (!Array.isArray(result?.jobs)) throw new Error('GitHub job list is malformed');
      jobs.push(...result.jobs);
      if (result.jobs.length < 100) return jobs;
    }
    throw new Error('GitHub job list exceeds the bounded page limit');
  }

  async listWorkflowArtifacts(runId) {
    if (!/^[1-9][0-9]{0,19}$/.test(String(runId))) throw new Error('GitHub run identity is invalid');
    const artifacts = [];
    for (let page = 1; page <= 10; page++) {
      const result = await this.#read('/repos/' + REPOSITORY + '/actions/runs/' + runId + '/artifacts?per_page=100&page=' + page);
      if (!Array.isArray(result?.artifacts)) throw new Error('GitHub artifact list is malformed');
      artifacts.push(...result.artifacts);
      if (result.artifacts.length < 100) return artifacts;
    }
    throw new Error('GitHub artifact list exceeds the bounded page limit');
  }

  async downloadArtifactZip(artifactId) {
    if (!/^[1-9][0-9]{0,19}$/.test(String(artifactId))) throw new Error('GitHub artifact identity is invalid');
    let response;
    try {
      response = await this.fetch(API + '/repos/' + REPOSITORY + '/actions/artifacts/' + artifactId + '/zip', {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
        headers: {
          accept: 'application/vnd.github+json',
          authorization: 'Bearer ' + await this.#getToken(),
          'x-github-api-version': '2022-11-28',
          'user-agent': 'scrolith-api-promotion-broker',
        },
      });
    } catch { throw new Error('GitHub artifact download request failed'); }
    if (![301, 302, 303, 307, 308].includes(response.status)) throw new Error('GitHub artifact download redirect is unavailable');
    const location = response.headers.get('location');
    let download;
    try { download = new URL(location); } catch { throw new Error('GitHub artifact download location is invalid'); }
    const approvedDownloadHost = download.hostname.endsWith('.blob.core.windows.net') ||
      download.hostname.endsWith('.actions.githubusercontent.com');
    if (download.protocol !== 'https:' || download.username || download.password || download.port ||
        !approvedDownloadHost || download.pathname.length < 1) {
      throw new Error('GitHub artifact download host is outside the approved artifact storage boundary');
    }
    let payload;
    try {
      payload = await this.fetch(download, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(120_000),
        headers: { accept: 'application/zip' },
      });
    } catch { throw new Error('GitHub artifact archive could not be retrieved'); }
    if (!payload.ok) throw new Error('GitHub artifact archive request was rejected');
    const declaredLength = Number(payload.headers.get('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > MAX_ARTIFACT_BYTES) throw new Error('GitHub artifact archive exceeds the size limit');
    if (!payload.body) throw new Error('GitHub artifact archive is empty');
    const reader = payload.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_ARTIFACT_BYTES) {
          await reader.cancel();
          throw new Error('GitHub artifact archive exceeds the size limit');
        }
        chunks.push(Buffer.from(value));
      }
    } catch { throw new Error('GitHub artifact archive could not be read within policy'); }
    if (total === 0) throw new Error('GitHub artifact archive is empty');
    return Buffer.concat(chunks, total);
  }

  async getEnvironment(repository, name) {
    if (repository !== REPOSITORY || !APPROVAL_ENVS.has(name)) throw new Error('GitHub environment is outside the pinned policy');
    return this.#read('/repos/' + REPOSITORY + '/environments/' + encodeURIComponent(name));
  }

  close() { this.installationToken = null; this.privateKeyPem = ''; }
}

export { appJwt as createGitHubAppJwtForTest };
