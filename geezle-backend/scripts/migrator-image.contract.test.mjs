import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repositoryRoot = path.resolve(backendRoot, '..');
const dockerfile = readFileSync(path.join(repositoryRoot, 'deploy/docker/backend.Dockerfile'), 'utf8');
const dockerignore = readFileSync(path.join(repositoryRoot, '.dockerignore'), 'utf8');
const manifestPath = path.join(backendRoot, 'deploy/migrator/package.json');
const lockPath = path.join(backendRoot, 'deploy/migrator/package-lock.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
const backendManifest = JSON.parse(readFileSync(path.join(backendRoot, 'package.json'), 'utf8'));

function migratorStage() {
  const start = dockerfile.indexOf('FROM node-base AS migrator');
  const end = dockerfile.indexOf('FROM node-base AS runtime', start);
  assert.notEqual(start, -1, 'migrator stage must start from the pinned Node base');
  assert.notEqual(end, -1, 'runtime stage must follow the migrator stage');
  return dockerfile.slice(start, end);
}

test('migrator installs only its locked CLI dependency tree and project migration inputs', () => {
  const stage = migratorStage();
  assert.doesNotMatch(stage, /FROM builder|COPY --from=builder/);
  assert.match(stage, /COPY geezle-backend\/deploy\/migrator\/package\*\.json/);
  assert.match(stage, /npm ci --no-audit --no-fund/);
  assert.doesNotMatch(stage, /npm ci --include=dev/);
  assert.match(stage, /COPY geezle-backend\/prisma \.\/prisma/);
  assert.match(stage, /COPY geezle-backend\/prisma\.config\.ts \.\/prisma\.config\.ts/);
  assert.match(stage, /USER migrator/);
  assert.match(stage, /CMD \["\.\/node_modules\/\.bin\/prisma", "migrate", "deploy"\]/);
  assert.doesNotMatch(stage, /HEALTHCHECK/);
});

test('root Docker context exposes only the migrator package manifests needed by COPY', () => {
  assert.match(dockerignore, /^!geezle-backend\/deploy\/$/m);
  assert.match(dockerignore, /^geezle-backend\/deploy\/\*$/m);
  assert.match(dockerignore, /^!geezle-backend\/deploy\/migrator\/$/m);
  assert.match(dockerignore, /^geezle-backend\/deploy\/migrator\/\*$/m);
  assert.match(dockerignore, /^!geezle-backend\/deploy\/migrator\/package\.json$/m);
  assert.match(dockerignore, /^!geezle-backend\/deploy\/migrator\/package-lock\.json$/m);
  assert.doesNotMatch(dockerignore, /^!geezle-backend\/deploy\/\*\*$/m);
  assert.doesNotMatch(dockerignore, /^!geezle-backend\/deploy\/migrator\/\*\*$/m);
  assert.match(dockerfile, /COPY geezle-backend\/deploy\/migrator\/package\*\.json \.\//);
});

test('the standalone migrator lock pins Prisma and the patched compatible Effect release without Jest glob', () => {
  assert.equal(manifest.private, true);
  assert.deepEqual(manifest.dependencies, { dotenv: '16.6.1', prisma: '7.10.1' });
  assert.deepEqual(manifest.overrides, { effect: '3.22.1' });
  assert.equal(lock.packages[''].name, manifest.name);
  assert.equal(lock.packages[''].dependencies.prisma, manifest.dependencies.prisma);
  assert.equal(lock.packages[''].dependencies.dotenv, manifest.dependencies.dotenv);
  assert.equal(lock.packages['node_modules/prisma'].version, '7.10.1');
  assert.equal(lock.packages['node_modules/dotenv'].version, '16.6.1');
  assert.equal(lock.packages['node_modules/effect'].version, '3.22.1');
  assert.equal(Object.keys(lock.packages).some((name) => /(^|\/)glob$/.test(name)), false);
  assert.match(backendManifest.devDependencies.prisma, /^\^7\.10\.0$/);
});
