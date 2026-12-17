import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const digest = /^[0-9a-f]{64}$/;
const commit = /^[0-9a-f]{40}$/;
const clean = (s) => typeof s === 'string' && s.length > 0 && !/unverified|placeholder/i.test(s);
const exactKeys = (value, names) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === [...names].sort().join(',');
const isGuid = (s) => clean(s) && guid.test(s) && !/^0{8}-0{4}-0{4}-0{4}-0{12}$/i.test(s);

// This checks input shape only. It cannot verify ownership, approval, resource
// state, credentials, role assignments, recovery evidence or availability.
export function validateReleasePlan(input) {
  if (!exactKeys(input, ['tenantId', 'subscriptionId', 'resourceGroup', 'registryName', 'apiAppName', 'publisherClientId', 'deployerClientId', 'apiImage', 'sourceCommit', 'dataDecision'])) return false;
  if (!isGuid(input.tenantId) || !isGuid(input.subscriptionId) || input.tenantId.toLowerCase() === input.subscriptionId.toLowerCase()) return false;
  if (!isGuid(input.publisherClientId) || !isGuid(input.deployerClientId) || input.publisherClientId.toLowerCase() === input.deployerClientId.toLowerCase()) return false;
  if (!clean(input.resourceGroup) || !/^[a-z0-9_.()-]{1,90}$/i.test(input.resourceGroup) || input.resourceGroup.endsWith('.')) return false;
  if (!clean(input.registryName) || !/^[a-z0-9]{5,50}$/.test(input.registryName)) return false;
  if (!clean(input.apiAppName) || !/^[a-z][a-z0-9-]{0,30}[a-z0-9]$/.test(input.apiAppName) || /--/.test(input.apiAppName)) return false;
  if (!clean(input.sourceCommit) || !commit.test(input.sourceCommit)) return false;
  if (typeof input.apiImage !== 'string') return false;
  const prefix = input.registryName + '.azurecr.io/scrolith-backend-runtime@sha256:';
  if (!input.apiImage.startsWith(prefix) || !digest.test(input.apiImage.slice(prefix.length))) return false;
  const decision = input.dataDecision;
  if (!exactKeys(decision, ['mode', 'ownerDecisionReference', 'recoveryAssessmentReference', 'restoreEvidenceReference'])) return false;
  if (!['restore', 'new-empty'].includes(decision.mode) || !clean(decision.ownerDecisionReference) || !clean(decision.recoveryAssessmentReference)) return false;
  if (decision.mode === 'restore' && !clean(decision.restoreEvidenceReference)) return false;
  if (decision.mode === 'new-empty' && decision.restoreEvidenceReference !== '') return false;
  return true;
}

async function main(args) {
  if (args.length !== 1) throw new Error('invalid input');
  const input = JSON.parse(await readFile(resolve(args[0]), 'utf8'));
  if (!validateReleasePlan(input)) throw new Error('invalid input');
  process.stdout.write('release_plan_shape_validated=true\n');
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(() => {
    process.stderr.write('Release plan validation failed. No resources were inspected or changed.\n');
    process.exitCode = 1;
  });
}
