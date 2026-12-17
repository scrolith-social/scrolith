import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const templatePath = new URL('../infra/new-account/foundation.bicep', import.meta.url);
const paramsPath = new URL('../infra/new-account/foundation.parameters.example.json', import.meta.url);
const source = readFileSync(templatePath, 'utf8');
const example = JSON.parse(readFileSync(paramsPath, 'utf8'));

test('example input contains no configured resource names, secrets or credentials', () => {
  assert.ok(Object.keys(example.parameters).length >= 7);
  for (const { value } of Object.values(example.parameters)) assert.equal(value, 'UNVERIFIED');
  assert.doesNotMatch(source, /d256e51d|3d2dc6a0|scrolithprodsea2026|rg-scrolith-sea-prod/i);
});

test('offline compiled foundation uses private services and creates no workload or credential', () => {
  const binary = process.env.BICEP_BIN;
  assert.ok(binary, 'BICEP_BIN must reference a verified Bicep CLI');
  const result = spawnSync(binary, ['build', templatePath.pathname.replace(/^\/([A-Za-z]:)/, '$1'), '--stdout'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const arm = JSON.parse(result.stdout);
  const items = Object.values(arm.resources);
  const find = (type) => {
    const matches = items.filter((v) => v.type?.toLowerCase() === type.toLowerCase());
    assert.equal(matches.length, 1, type);
    return matches[0];
  };
  assert.equal(items.length, 4);
  const registry = find('Microsoft.ContainerRegistry/registries');
  assert.equal(registry.sku.name, 'Premium');
  assert.equal(registry.properties.adminUserEnabled, false);
  assert.equal(registry.properties.publicNetworkAccess, 'Disabled');
  assert.equal(registry.properties.roleAssignmentMode, 'AbacRepositoryPermissions');
  const storage = find('Microsoft.Storage/storageAccounts');
  assert.equal(storage.properties.publicNetworkAccess, 'Disabled');
  assert.equal(storage.properties.allowSharedKeyAccess, false);
  assert.equal(storage.properties.allowBlobPublicAccess, false);
  const vault = find('Microsoft.KeyVault/vaults');
  assert.equal(vault.properties.publicNetworkAccess, 'Disabled');
  assert.equal(vault.properties.enableRbacAuthorization, true);
  assert.equal(vault.properties.enablePurgeProtection, true);
  assert.ok(find('Microsoft.Network/virtualNetworks'));
  for (const [key, parameter] of Object.entries(arm.parameters)) {
    if (key !== 'location') assert.equal(Object.hasOwn(parameter, 'defaultValue'), false, key);
  }
});

test('private connectivity compiles into scoped endpoints and DNS', () => {
  const template = new URL('../infra/new-account/private-connectivity.bicep', import.meta.url);
  const result = spawnSync(process.env.BICEP_BIN, ['build', template.pathname.replace(/^\/([A-Za-z]:)/, '$1'), '--stdout'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const arm = JSON.parse(result.stdout);
  const types = Object.values(arm.resources).map((v) => v.type);
  assert.deepEqual(types.sort(), ['Microsoft.Network/privateEndpoints','Microsoft.Network/privateEndpoints/privateDnsZoneGroups','Microsoft.Network/privateDnsZones','Microsoft.Network/privateDnsZones/virtualNetworkLinks'].sort());
  const endpoints = arm.variables.endpoints;
  assert.deepEqual(endpoints.map((v) => v.group), ['registry', 'blob', 'vault']);
  for (const item of endpoints) assert.match(item.targetId, /^\[resourceId\(/);
});
