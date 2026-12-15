import { canonicalize, sha256Canonical } from './canonical-json.mjs';
import { TARGET } from './contract.mjs';

const TOP_KEYS = new Set(['id', 'name', 'type', 'systemData', 'etag', 'location', 'tags', 'identity', 'kind', 'extendedLocation', 'properties']);
const PROPERTY_KEYS = new Set([
  'managedEnvironmentId', 'environmentId', 'workloadProfileName', 'configuration', 'template',
  'provisioningState', 'latestRevisionName', 'latestReadyRevisionName', 'runningStatus',
  'customDomainVerificationId', 'latestRevisionFqdn', 'outboundIpAddresses',
  'eventStreamEndpoint', 'fqdn',
]);
const IMAGE_REF = /^scrolithprodsea2026\.azurecr\.io\/scrolith-backend-runtime@sha256:[0-9a-f]{64}$/;
const SENSITIVE_ENV_NAME = /(?:PASSWORD|PASSWD|TOKEN|SECRET|CREDENTIAL|PRIVATE_KEY|DATABASE_URL|CONNECTION_STRING|API_KEY)/i;

function fail(message) { throw new Error(message); }
function withoutUndefined(value) {
  if (Array.isArray(value)) return value.map(withoutUndefined);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([, item]) => item !== undefined)
    .map(([key, item]) => [key, withoutUndefined(item)]));
}

function rejectSecretValues(value, path = '$') {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => rejectSecretValues(item, path + '[' + index + ']'));
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    if (key === 'value' && /(?:secret|credential|password|token)/i.test(path)) {
      fail('ARM returned a secret value; broker refuses to inspect or persist it');
    }
    rejectSecretValues(item, path + '.' + key);
  }
}

function requiredTraffic(ingress) {
  if (ingress?.external !== true) fail('API ingress differs from the reviewed contract');
  const traffic = ingress.traffic ?? [];
  if (traffic.length !== 1 || traffic[0]?.weight !== 100 || traffic[0]?.latestRevision !== true) {
    fail('API traffic differs from the reviewed contract');
  }
}

export function appBaseline(app, { allowedResourceId = TARGET.resourceId, requiredCurrentImage } = {}) {
  if (typeof app?.id !== 'string' || app.id.toLowerCase() !== allowedResourceId.toLowerCase()) fail('API resource ID differs from the fixed target');
  if (app?.properties?.provisioningState !== 'Succeeded') fail('API app is not provisioned successfully');

  for (const key of Object.keys(app)) if (!TOP_KEYS.has(key)) fail('Unknown top-level ARM field blocks promotion: ' + key);
  const properties = app.properties;
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) fail('ARM properties are malformed');
  for (const key of Object.keys(properties)) if (!PROPERTY_KEYS.has(key)) fail('Unknown writable API resource property blocks promotion: ' + key);
  if (!properties.configuration || !properties.template) fail('ARM app configuration is incomplete');
  if (properties.configuration.activeRevisionsMode !== 'Single') fail('API revision mode differs from the reviewed contract');

  rejectSecretValues(properties.configuration.secrets ?? [], '$.properties.configuration.secrets');
  const ingress = properties.configuration.ingress ?? {};
  requiredTraffic(ingress);

  const containers = properties.template.containers;
  if (!Array.isArray(containers) || containers.length < 1 ||
      containers.some(c => !c || typeof c !== 'object' || Array.isArray(c) || typeof c.name !== 'string') ||
      new Set(containers.map(c => c.name)).size !== containers.length ||
      containers.filter(c => c.name === TARGET.containerName).length !== 1) {
    fail('Expected a unique, explicitly named API container');
  }
  for (const container of containers) {
    if (!Array.isArray(container.env ?? [])) fail('Container environment is malformed');
    for (const variable of container.env ?? []) {
      if (!variable || typeof variable.name !== 'string' ||
          (!Object.hasOwn(variable, 'value') && !Object.hasOwn(variable, 'secretRef')) ||
          Object.hasOwn(variable, 'value') && Object.hasOwn(variable, 'secretRef') ||
          Object.hasOwn(variable, 'value') && typeof variable.value !== 'string' ||
          Object.hasOwn(variable, 'secretRef') && typeof variable.secretRef !== 'string') {
        fail('Container environment entry is malformed');
      }
      if (SENSITIVE_ENV_NAME.test(variable.name) && Object.hasOwn(variable, 'value')) {
        fail('ARM exposed a sensitive environment value; broker refuses to persist or patch it');
      }
    }
  }
  const api = containers.find(c => c.name === TARGET.containerName);
  if (requiredCurrentImage && api.image !== requiredCurrentImage) fail('Current API image differs from the request baseline');

  const configuration = structuredClone(properties.configuration);
  if (Array.isArray(configuration.secrets)) {
    configuration.secrets = configuration.secrets.map(secret => {
      if (Object.hasOwn(secret ?? {}, 'value')) fail('ARM returned a secret value; broker refuses to inspect or persist it');
      return secret;
    });
  }
  const stableProperties = {
    managedEnvironmentId: properties.managedEnvironmentId,
    environmentId: properties.environmentId,
    workloadProfileName: properties.workloadProfileName,
    configuration,
    template: properties.template,
  };
  const stable = withoutUndefined({
    id: app.id.toLowerCase(),
    location: app.location,
    tags: app.tags,
    identity: app.identity,
    kind: app.kind,
    extendedLocation: app.extendedLocation,
    properties: stableProperties,
  });
  return Object.freeze({
    sha256: sha256Canonical(stable),
    image: api.image,
    templateContainers: containers,
    latestRevisionName: properties.latestRevisionName,
    latestReadyRevisionName: properties.latestReadyRevisionName,
    stable,
  });
}

/** JSON Merge Patch replaces arrays; the entire container array is explicitly preserved. */
export function buildImageOnlyPatch(app, imageRef, expectedBaselineSha256) {
  if (!IMAGE_REF.test(imageRef)) fail('Image must be an immutable digest in the approved repository');
  const baseline = appBaseline(app);
  if (baseline.sha256 !== expectedBaselineSha256) fail('Production baseline drift detected; no update submitted');
  const containers = baseline.templateContainers.map(container => container.name === TARGET.containerName
    ? { ...structuredClone(container), image: imageRef }
    : structuredClone(container));
  if (containers.filter(c => c.name === TARGET.containerName && c.image === imageRef).length !== 1) fail('Image update did not target exactly the API container');
  return { properties: { template: { containers } } };
}

/** Reversing the sole approved image change must recreate the captured baseline hash. */
export function assertImageOnlyBaselineTransition(afterApp, expectedBaselineSha256, previousImage, expectedImage) {
  const observed = appBaseline(afterApp);
  if (observed.image !== expectedImage || !IMAGE_REF.test(previousImage)) fail('Serving API image differs from the frozen promotion');
  const restored = structuredClone(afterApp);
  const api = restored.properties.template.containers.find(container => container.name === TARGET.containerName);
  if (!api) fail('API container is missing from the observed revision');
  api.image = previousImage;
  if (appBaseline(restored).sha256 !== expectedBaselineSha256) {
    fail('Post-update API configuration differs beyond the approved image reference');
  }
  return true;
}

export function assertImageOnlyMutation(before, patch) {
  if (!patch || Object.keys(patch).length !== 1 || !Object.hasOwn(patch, 'properties')) fail('Unexpected top-level ARM patch field');
  if (Object.keys(patch.properties ?? {}).length !== 1 || !Object.hasOwn(patch.properties, 'template')) fail('Only the app template may be patched');
  if (Object.keys(patch.properties.template ?? {}).length !== 1 ||
      Object.keys(patch.properties.template)[0] !== 'containers') fail('Only the container array may be patched');

  const oldContainers = before?.properties?.template?.containers;
  const nextContainers = patch.properties.template.containers;
  if (!Array.isArray(oldContainers) || !Array.isArray(nextContainers) || nextContainers.length !== oldContainers.length) {
    fail('Container array replacement would add or remove a container');
  }
  for (const old of oldContainers) {
    const matches = nextContainers.filter(item => item?.name === old.name);
    if (matches.length !== 1) fail('Container array replacement changes container identities');
    const original = structuredClone(old);
    const updated = structuredClone(matches[0]);
    if (old.name === TARGET.containerName) {
      if (!IMAGE_REF.test(updated.image)) fail('Invalid immutable image target');
      original.image = updated.image;
    }
    if (canonicalize(original) !== canonicalize(updated)) fail('Container configuration differs beyond the image reference');
  }
  const beforeApi = oldContainers.find(item => item.name === TARGET.containerName);
  const afterApi = nextContainers.find(item => item.name === TARGET.containerName);
  if (beforeApi.image === afterApi.image) fail('Requested mutation does not change the image');
  return true;
}
