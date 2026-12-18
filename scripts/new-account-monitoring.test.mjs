import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

test('private monitoring template compiles with a scoped workspace and no secrets', () => {
  assert.ok(process.env.BICEP_BIN);
  const file = new URL('../infra/new-account/monitoring.bicep', import.meta.url);
  const source = readFileSync(file, 'utf8');
  assert.doesNotMatch(source, /d256e51d|3d2dc6a0|rg-scrolith-sea-prod|scrolithprodsea2026/i);
  const result = spawnSync(process.env.BICEP_BIN, ['build', file.pathname.replace(/^\/([A-Za-z]:)/, '$1'), '--stdout'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const arm = JSON.parse(result.stdout);
  const resources = Object.values(arm.resources);
  assert.equal(resources.length, 4);
  const find = (t) => {
    const item = resources.find((r) => r.type === t);
    assert.ok(item, t);
    return item;
  };
  const workspace = find('Microsoft.OperationalInsights/workspaces');
  assert.equal(workspace.properties.publicNetworkAccessForIngestion, 'Disabled');
  assert.equal(workspace.properties.publicNetworkAccessForQuery, 'Disabled');
  assert.match(workspace.properties.retentionInDays, /parameters/);
  assert.match(workspace.properties.workspaceCapping.dailyQuotaGb, /parameters/);
  const scope = find('Microsoft.Insights/privateLinkScopes');
  assert.equal(scope.properties.accessModeSettings.ingestionAccessMode, 'PrivateOnly');
  assert.equal(scope.properties.accessModeSettings.queryAccessMode, 'PrivateOnly');
  assert.ok(find('Microsoft.Insights/privateLinkScopes/scopedResources'));
  const endpoint = find('Microsoft.Network/privateEndpoints');
  assert.deepEqual(endpoint.properties.privateLinkServiceConnections[0].properties.groupIds, ['azuremonitor']);
  assert.match(endpoint.properties.subnet.id, /^\[resourceId\(/);
});
