import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

function compile(name) {
  assert.ok(process.env.BICEP_BIN, 'BICEP_BIN must point to a verified Bicep compiler');
  const file = new URL('../infra/new-account/' + name + '.bicep', import.meta.url);
  const source = readFileSync(file, 'utf8');
  assert.doesNotMatch(source, /d256e51d|3d2dc6a0|rg-scrolith-sea-prod|scrolithprodsea2026/i);
  const path = file.pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const result = spawnSync(process.env.BICEP_BIN, ['build', path, '--stdout'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('PostgreSQL template uses private networking, secure parameters and no database creation', () => {
  const arm = compile('postgres');
  assert.equal(arm.parameters.administratorPassword.type, 'securestring');
  assert.equal(Object.hasOwn(arm.parameters.administratorPassword, 'defaultValue'), false);
  const resources = Object.values(arm.resources);
  assert.equal(resources.length, 1);
  assert.equal(resources[0].type, 'Microsoft.DBforPostgreSQL/flexibleServers');
  const props = resources[0].properties;
  assert.equal(props.version, '17');
  assert.equal(props.network.publicNetworkAccess, 'Disabled');
  assert.match(props.network.delegatedSubnetResourceId, /parameters/);
  assert.match(props.network.privateDnsZoneArmResourceId, /parameters/);
  assert.equal(props.storage.autoGrow, 'Enabled');
  assert.match(props.backup.backupRetentionDays, /parameters/);
});

test('Redis requires encrypted transport, EnterpriseCluster and Entra access', () => {
  const arm = compile('redis');
  const resources = Object.values(arm.resources);
  assert.equal(resources.length, 2);
  const cluster = resources.find((r) => r.type === 'Microsoft.Cache/redisEnterprise');
  const db = resources.find((r) => r.type === 'Microsoft.Cache/redisEnterprise/databases');
  assert.equal(cluster.properties.publicNetworkAccess, 'Disabled');
  assert.equal(cluster.properties.highAvailability, 'Enabled');
  assert.equal(cluster.properties.minimumTlsVersion, '1.2');
  assert.equal(db.properties.accessKeysAuthentication, 'Disabled');
  assert.equal(db.properties.clientProtocol, 'Encrypted');
  assert.equal(db.properties.clusteringPolicy, 'EnterpriseCluster');
  assert.equal(db.properties.port, 10000);
});

test('data networking adds PostgreSQL delegation and a private Redis endpoint', () => {
  const arm = compile('data-network');
  const resources = Object.values(arm.resources);
  assert.equal(resources.length, 5);
  const subnet = resources.find((r) => r.type === 'Microsoft.Network/virtualNetworks/subnets');
  assert.equal(subnet.properties.delegations[0].properties.serviceName, 'Microsoft.DBforPostgreSQL/flexibleServers');
  const endpoint = resources.find((r) => r.type === 'Microsoft.Network/privateEndpoints');
  const link = endpoint.properties.privateLinkServiceConnections[0].properties;
  assert.deepEqual(link.groupIds, ['redisEnterprise']);
  assert.match(link.privateLinkServiceId, /^\[resourceId\(/);
  assert.ok(resources.some((r) => r.type === 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups'));
});
