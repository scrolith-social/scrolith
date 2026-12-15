import test from 'node:test';
import assert from 'node:assert/strict';
import { appBaseline, assertImageOnlyBaselineTransition, assertImageOnlyMutation, buildImageOnlyPatch } from '../src/image-update.mjs';
import { TARGET } from '../src/contract.mjs';
import { makeApp, CURRENT_IMAGE } from './fixtures.mjs';

const approved = TARGET.registry + '/' + TARGET.repository + '@sha256:' + 'a'.repeat(64);

test('baseline covers full writable app configuration and ignores only read-only metadata', () => {
  const app = makeApp();
  const first = appBaseline(app);
  const changed = makeApp({ tags: { service: 'api', owner: 'changed' } });
  assert.notEqual(appBaseline(changed).sha256, first.sha256);
  const withEtagChange = makeApp({ etag: 'W/"new"' });
  assert.equal(appBaseline(withEtagChange).sha256, first.sha256);
  assert.equal(first.image, CURRENT_IMAGE);
});

test('image patch replaces the full containers array while changing only the API image', () => {
  const app = makeApp();
  const baseline = appBaseline(app);
  const patch = buildImageOnlyPatch(app, approved, baseline.sha256);
  assert.equal(patch.properties.template.containers.length, 2);
  assert.equal(patch.properties.template.containers.find(c => c.name === 'api').image, approved);
  assert.equal(patch.properties.template.containers.find(c => c.name === 'sidecar').image, app.properties.template.containers[1].image);
  assert.deepEqual(patch.properties.template.containers.find(c => c.name === 'api').env, app.properties.template.containers[0].env);
  assert.equal(assertImageOnlyMutation(app, patch), true);
  assert.deepEqual(Object.keys(patch), ['properties']);
});

test('stale baseline, mutable tags, wrong repository, and target changes fail closed', () => {
  const app = makeApp();
  assert.throws(() => buildImageOnlyPatch(app, approved, '0'.repeat(64)), /drift/);
  assert.throws(() => buildImageOnlyPatch(app, TARGET.registry + '/' + TARGET.repository + ':latest', appBaseline(app).sha256), /immutable/);
  assert.throws(() => buildImageOnlyPatch(app, 'other.azurecr.io/app@sha256:' + 'a'.repeat(64), appBaseline(app).sha256), /immutable/);
  const patch = buildImageOnlyPatch(app, approved, appBaseline(app).sha256);
  patch.properties.template.containers[0].env[0].value = 'tampered';
  assert.throws(() => assertImageOnlyMutation(app, patch), /differs/);
});

test('unknown ARM writable fields and secret values reject baseline capture', () => {
  const unknown = makeApp({ properties: { unexpectedWritable: { dangerous: true } } });
  assert.throws(() => appBaseline(unknown), /Unknown writable/);
  const secret = makeApp({ properties: { configuration: { activeRevisionsMode: 'Single', ingress: { external: true, traffic: [{ latestRevision: true, weight: 100 }] }, secrets: [{ name: 'credential', value: 'do-not-expose' }] } } });
  assert.throws(() => appBaseline(secret), /secret value/);
});

test('sensitive environment variables must use secret references, never plain values', () => {
  const app = makeApp();
  const api = app.properties.template.containers.find(item => item.name === 'api');
  api.env.push({ name: 'JWT_SECRET', value: 'synthetic-test-marker' });
  assert.throws(() => appBaseline(app), /sensitive environment value/);
});

test('JSON Merge Patch array behavior is explicitly asserted', () => {
  const app = makeApp();
  const patch = buildImageOnlyPatch(app, approved, appBaseline(app).sha256);
  assert.equal(Array.isArray(patch.properties.template.containers), true);
  assert.equal(patch.properties.template.containers.length, app.properties.template.containers.length);
});

test('reversing the API image update recreates the exact captured baseline', () => {
  const app = makeApp();
  const baseline = appBaseline(app);
  const target = TARGET.registry + '/' + TARGET.repository + '@sha256:' + '3'.repeat(64);
  const patch = buildImageOnlyPatch(app, target, baseline.sha256);
  const after = structuredClone(app);
  after.properties.template.containers = structuredClone(patch.properties.template.containers);
  assert.equal(assertImageOnlyBaselineTransition(after, baseline.sha256, baseline.image, target), true);
  after.properties.template.scale.maxReplicas++;
  assert.throws(() => assertImageOnlyBaselineTransition(after, baseline.sha256, baseline.image, target), /differs beyond/);
});
