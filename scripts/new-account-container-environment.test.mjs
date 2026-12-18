import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

test('internal Consumption environment compiles with both Azure Monitor log categories', () => {
  assert.ok(process.env.BICEP_BIN);
  const file = new URL('../infra/new-account/container-environment.bicep', import.meta.url);
  const source = readFileSync(file, 'utf8');
  assert.doesNotMatch(source, /d256e51d|3d2dc6a0|rg-scrolith-sea-prod|scrolithprodsea2026/i);
  const result = spawnSync(process.env.BICEP_BIN, ['build', file.pathname.replace(/^\/([A-Za-z]:)/, '$1'), '--stdout'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const arm = JSON.parse(result.stdout);
  const resources = Object.values(arm.resources);
  assert.equal(resources.length, 2);
  const env = resources.find((r) => r.type === 'Microsoft.App/managedEnvironments');
  const logs = resources.find((r) => r.type === 'Microsoft.Insights/diagnosticSettings');
  assert.equal(env.properties.vnetConfiguration.internal, true);
  assert.equal(env.properties.appLogsConfiguration.destination, 'azure-monitor');
  assert.equal(env.properties.workloadProfiles[0].workloadProfileType, 'Consumption');
  assert.deepEqual(logs.properties.logs.map((x) => x.category), ['ContainerAppConsoleLogs', 'ContainerAppSystemLogs']);
  assert.ok(logs.properties.logs.every((x) => x.enabled));
  assert.match(logs.properties.workspaceId, /parameters/);
});
