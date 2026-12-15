import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFile(resolve(root, path), 'utf8');

test('runtime image is pinned, non-root, locked, and records its source revision', async () => {
  const dockerfile = await read('Dockerfile');
  assert.match(dockerfile, /^FROM node:26\.15\.0-bookworm-slim@sha256:da84d761a68a1237f1305159c7230fb84b9b8f9c1ad14b59be8042c853902a40$/m);
  assert.match(dockerfile, /npm ci --omit=dev --ignore-scripts --no-audit --no-fund --registry=https:\/\/registry\.npmjs\.org/);
  assert.match(dockerfile, /npm cache clean --force/);
  assert.match(dockerfile, /^USER node$/m);
  assert.match(dockerfile, /^ARG VCS_REF$/m);
  assert.match(dockerfile, /LABEL org\.opencontainers\.image\.source="https:\/\/github\.com\/scrolith-social\/scrolith"/);
  assert.match(dockerfile, /org\.opencontainers\.image\.revision="\$VCS_REF"/);
  assert.match(dockerfile, /^COPY --chown=node:node src \.\/src$/m);
  assert.match(dockerfile, /^ENTRYPOINT \["node", "src\/runtime-composition\.mjs"\]$/m);
  assert.match(dockerfile, /^EXPOSE 8080$/m);
  assert.deepEqual(dockerfile.split(/\r?\n/).filter(line => /^ARG\s/.test(line)), ['ARG VCS_REF']);
  assert.doesNotMatch(dockerfile, /(?:GITHUB_APP_PRIVATE_KEY|DATABASE_URL|AZURE_CLIENT_SECRET|BEGIN [A-Z ]+ PRIVATE KEY)/i);
  const copies = dockerfile.split(/\r?\n/).filter(line => /^COPY\s/.test(line));
  assert.deepEqual(copies, [
    'COPY --chown=node:node package.json package-lock.json ./',
    'COPY --chown=node:node src ./src',
  ]);
});

test('build context excludes credentials, cloud configuration, dependencies, and test fixtures', async () => {
  const ignore = await read('.dockerignore');
  const ignored = new Set(ignore.split(/\r?\n/));
  for (const entry of ['.git', 'node_modules', 'test', 'scripts', '*.log', '.npmrc']) {
    assert.ok(ignored.has(entry), `build context must exclude ${entry}`);
  }
  assert.doesNotMatch(ignore, /^!.*(?:\.npmrc|\.env|credential|secret)/m);
});

test('runtime implementation and approval documents run through credential-free PR validation', async () => {
  const workflow = await read('../../.github/workflows/api-promotion-broker-validation.yml');
  const packageJson = JSON.parse(await read('package.json'));
  assert.match(workflow, /permissions:\s*\n\s+contents: read/);
  assert.equal(packageJson.engines.node, '>=24 <25 || >=26 <27');
  assert.match(workflow, /node-version:\s*\['24\.24\.0',\s*'26\.15\.0'\]/);
  assert.match(workflow, /node-version:\s*\$\{\{ matrix\.node-version \}\}/);
  assert.match(workflow, /docs\/approvals\/API-PROMOTION-BROKER-\*\.md/);
  assert.match(workflow, /docs\/security\/API-PROMOTION-BROKER-\*\.md/);
  assert.doesNotMatch(workflow, /id-token:\s*write|azure\/login|az\s+login|docker\/login|publish|deploy/i);
});
