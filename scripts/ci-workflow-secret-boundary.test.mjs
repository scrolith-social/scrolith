import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const read = (relative) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8').replaceAll('\r\n', '\n');
const workflow = read('../.github/workflows/ci.yml');
const releaseValidation = read('../.github/workflows/backend-api-production-release.yml');
const packageManifest = JSON.parse(read('../package.json'));
const lines = workflow.split('\n');

function job(name) {
  const start = lines.findIndex((line) => line === `  ${name}:`);
  assert.notEqual(start, -1, `workflow must define ${name}`);
  const end = lines.findIndex((line, index) => index > start && /^  [a-zA-Z0-9_-]+:\s*$/.test(line));
  return lines.slice(start, end === -1 ? lines.length : end).join('\n');
}

const beforeJobs = lines.slice(0, lines.findIndex((line) => line === 'jobs:')).join('\n');
const build = job('build');
const e2e = job('e2e-production');
const deploy = job('deploy');

test('pull request build and tests receive only the inert backend URL', () => {
  assert.doesNotMatch(beforeJobs, /\$\{\{\s*secrets\./);
  assert.doesNotMatch(build, /\$\{\{\s*(?:secrets|vars)\./);
  assert.match(build, /VITE_BACKEND_URL:\s*https:\/\/backend\.invalid/);
  assert.match(build, /BACKEND_URL:\s*https:\/\/backend\.invalid/);
  assert.match(build, /npm ci/);
  assert.match(build, /npm run build/);
  assert.match(build, /node-version:\s*'22\.24\.0'/);
  assert.match(build, /Run required frontend certification unit tests[\s\S]*?test -f package\.json[\s\S]*?npm run test:cert:unit/);
  assert.equal(typeof packageManifest.scripts?.['test:cert:unit'], 'string');
  assert.doesNotMatch(build, /npm run test(?:\s|$).*--if-present/);
  assert.match(build, /uses:\s*actions\/checkout@[^\n]+[\s\S]*?persist-credentials: false/);
  assert.doesNotMatch(build, /Cypress|run_e2e/);
  assert.match(workflow, /pull_request:\s*\n\s+branches: \[ main, master \]/);
  assert.doesNotMatch(workflow, /pull_request_target:/);
});

test('Cypress access is manual, main-only, and protected by production approval', () => {
  assert.match(e2e, /github\.event_name == 'workflow_dispatch'/);
  assert.match(e2e, /github\.ref == 'refs\/heads\/main'/);
  assert.match(e2e, /inputs\.run_e2e == true/);
  assert.match(e2e, /environment:\s*\n\s+name: production/);
  assert.match(e2e, /node-version:\s*'22\.24\.0'/);
  assert.match(e2e, /uses:\s*actions\/checkout@[^\n]+[\s\S]*?persist-credentials: false/);
  assert.match(e2e, /Install frontend dependencies without deployment secrets[\s\S]*?npm ci/);
  assert.match(e2e, /Run Cypress against the approved backend[\s\S]*?BACKEND_URL:\s*\$\{\{\s*secrets\.BACKEND_URL\s*\}\}/);
  assert.doesNotMatch(e2e, /secrets\.(?:AWS_|S3_|CLOUDFRONT)|id-token:\s*write/);
});

test('production frontend build occurs only after manual main dispatch and production approval', () => {
  assert.match(deploy, /github\.event_name == 'workflow_dispatch'/);
  assert.match(deploy, /github\.ref == 'refs\/heads\/main'/);
  assert.match(deploy, /inputs\.deploy_production == true/);
  assert.match(deploy, /environment:\s*\n\s+name: production/);
  assert.match(deploy, /node-version:\s*'22\.24\.0'/);
  const installStep = deploy.slice(deploy.indexOf('- name: Install dependencies for approved production build'), deploy.indexOf('- name: Build frontend after production approval'));
  assert.match(installStep, /npm ci/);
  assert.doesNotMatch(installStep, /\$\{\{\s*secrets\./);
  const buildStep = deploy.slice(deploy.indexOf('- name: Build frontend after production approval'), deploy.indexOf('- name: Configure AWS credentials'));
  assert.match(buildStep, /BACKEND_URL:\s*\$\{\{\s*secrets\.BACKEND_URL\s*\}\}/);
  assert.match(buildStep, /VITE_BACKEND_URL:\s*\$\{\{\s*secrets\.BACKEND_URL\s*\}\}/);
  assert.doesNotMatch(buildStep, /AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|S3_BUCKET|CLOUDFRONT_DISTRIBUTION_ID/);
  assert.ok(deploy.indexOf('Build frontend after production approval') < deploy.indexOf('Configure AWS credentials'));
  assert.match(deploy, /uses:\s*aws-actions\/configure-aws-credentials/);
  assert.match(deploy, /S3_BUCKET:\s*\$\{\{\s*secrets\.S3_BUCKET\s*\}\}/);
  assert.doesNotMatch(workflow, /id-token:\s*write|azure\/login/);
});

test('deployment PR validation watches and executes this secret-boundary contract', () => {
  assert.match(releaseValidation, /- \.github\/workflows\/ci\.yml/);
  assert.match(releaseValidation, /- infra\/production-api-deployer-resource-group\.bicep/);
  assert.match(releaseValidation, /- scripts\/ci-workflow-secret-boundary\.test\.mjs/);
  assert.match(releaseValidation, /Check generic CI secret boundary and protected production build[\s\S]*?scripts\/ci-workflow-secret-boundary\.test\.mjs/);
  assert.match(releaseValidation, /Compile production API deployer proposal without Azure credentials/);
});

test('both workflows use immutable action revisions', () => {
  for (const yaml of [workflow, read('../.github/workflows/ci-secrets.yml')]) {
    for (const [, ref] of yaml.matchAll(/uses:\s*([^\s]+)/g)) assert.match(ref, /@[a-f0-9]{40}$/);
  }
});
