import { TARGET } from './contract.mjs';
import { appBaseline } from './image-update.mjs';

const API_VERSION = '2025-07-01';
const ARM_SCOPE = 'https://management.azure.com/.default';
const ARM_HOST = 'management.azure.com';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class ArmContainerAppClient {
  constructor({ credential, fetchImpl = fetch, subscriptionId = 'd256e51d-950a-4141-9209-462302844a14', resourceGroup = 'rg-scrolith-sea-prod', appName = 'ca-scrolith-api-sea-prod', clock = Date.now, pollIntervalMs = 5000 }) {
    this.credential = credential;
    this.fetch = fetchImpl;
    this.clock = clock;
    this.pollIntervalMs = pollIntervalMs;
    this.resourceId = '/subscriptions/' + subscriptionId + '/resourceGroups/' + resourceGroup + '/providers/Microsoft.App/containerApps/' + appName;
    if (this.resourceId.toLowerCase() !== TARGET.resourceId.toLowerCase()) throw new Error('ARM target is not the source-pinned API resource');
    this.resourceUrl = 'https://' + ARM_HOST + this.resourceId + '?api-version=' + API_VERSION;
  }

  async #token() {
    const access = await this.credential.getToken(ARM_SCOPE);
    if (!access?.token) throw new Error('ARM managed identity unavailable');
    return access.token;
  }

  async getApiApp() {
    const token = await this.#token();
    const response = await this.fetch(this.resourceUrl, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: { authorization: 'Bearer ' + token, accept: 'application/json' },
    });
    if (!response.ok) throw new Error('ARM API resource read failed');
    const app = await response.json();
    if (app.id?.toLowerCase() !== TARGET.resourceId.toLowerCase()) throw new Error('ARM returned an unexpected API resource');
    return { ...app, etag: response.headers.get('etag') ?? app.etag };
  }

  /** Exactly one PATCH call; the caller durably fences this request before invoking it. */
  async patchApiImageOnce({ patch, requestId, expectedBaselineSha256 }) {
    if (!UUID_V4.test(requestId ?? '')) throw new Error('ARM client request identity is invalid');
    if (!/^[0-9a-f]{64}$/.test(expectedBaselineSha256 ?? '')) throw new Error('ARM baseline hash is required');
    const immediatelyBefore = await this.getApiApp();
    if (appBaseline(immediatelyBefore).sha256 !== expectedBaselineSha256) throw new Error('API baseline changed before the single PATCH');
    const token = await this.#token();
    const response = await this.fetch(this.resourceUrl, {
      method: 'PATCH', redirect: 'manual', signal: AbortSignal.timeout(30_000),
      headers: {
        authorization: 'Bearer ' + token,
        accept: 'application/json',
        'content-type': 'application/merge-patch+json',
        'x-ms-client-request-id': requestId,
      },
      body: JSON.stringify(patch),
    });
    const operationRef = response.headers.get('azure-asyncoperation') ?? response.headers.get('operation-location') ?? response.headers.get('location');
    if (operationRef) {
      const resolved = new URL(operationRef, this.resourceUrl);
      if (resolved.protocol !== 'https:' || resolved.hostname !== ARM_HOST || resolved.username || resolved.password ||
          resolved.port || !resolved.pathname.toLowerCase().startsWith('/subscriptions/d256e51d-950a-4141-9209-462302844a14/')) {
        throw new Error('ARM returned an untrusted operation URL');
      }
    }
    if (response.status !== 200 && response.status !== 202) throw new Error('ARM image update was not accepted');
    return Object.freeze({ status: response.status === 202 ? 'accepted' : 'succeeded', operationRef, requestId });
  }

  async waitForOperation(operation, timeoutMs) {
    const end = this.clock() + timeoutMs;
    while (this.clock() < end) {
      if (operation.operationRef) {
        const token = await this.#token();
        const response = await this.fetch(operation.operationRef, {
          method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10_000),
          headers: { authorization: 'Bearer ' + token, accept: 'application/json' },
        });
        if (!response.ok) throw new Error('ARM operation status unavailable');
        const state = await response.json();
        const status = state.status ?? state.properties?.provisioningState;
        if (status === 'Failed' || status === 'Canceled') throw new Error('ARM operation failed');
        if (status === 'Succeeded') {
          const app = await this.getApiApp();
          if (app.properties?.provisioningState === 'Succeeded' &&
              app.properties?.latestRevisionName === app.properties?.latestReadyRevisionName) {
            return { status: 'Succeeded', revisionName: app.properties.latestReadyRevisionName, app };
          }
        }
      }
      const app = await this.getApiApp();
      if (app.properties?.provisioningState === 'Failed') throw new Error('Container App provisioning failed');
      const latest = app.properties?.latestRevisionName;
      const ready = app.properties?.latestReadyRevisionName;
      const api = app.properties?.template?.containers?.find(container => container.name === TARGET.containerName);
      if (app.properties?.provisioningState === 'Succeeded' && latest && latest === ready && api?.image) {
        return { status: 'Succeeded', revisionName: ready, app };
      }
      await new Promise(resolve => setTimeout(resolve, this.pollIntervalMs));
    }
    throw new Error('ARM operation or revision readiness timed out');
  }

  async verifyServingDigest(imageRef, revisionName) {
    const app = await this.getApiApp();
    const props = app.properties;
    const api = props?.template?.containers?.find(container => container.name === TARGET.containerName);
    const ingress = props?.configuration?.ingress;
    const traffic = ingress?.traffic ?? [];
    return {
      ok: props?.latestReadyRevisionName === revisionName && api?.image === imageRef &&
        ingress?.external === true && traffic.length === 1 &&
        traffic[0].latestRevision === true && traffic[0].weight === 100,
    };
  }
}
