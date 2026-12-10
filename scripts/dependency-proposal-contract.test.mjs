import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'));
const status = await readFile(new URL('../docs/quality/electron-dependency-validation-status.md', import.meta.url), 'utf8');
const workflow = await readFile(new URL('../.github/workflows/scrolith-authorized-remote-validation.yml', import.meta.url), 'utf8');

function jobBlock(name) {
  const lines = workflow.split(/\r?\n/);
  const start = lines.findIndex((line) => line === `  ${name}:`);
  assert.notEqual(start, -1, `job ${name} must exist`);
  let end = lines.findIndex((line, index) => index > start && /^  [A-Za-z0-9_-]+:\s*$/.test(line));
  if (end === -1) end = lines.length;
  return lines.slice(start, end).join('\n');
}

test('proposal pins the reported Electron and Cypress candidates and the patched tar release', () => {
  assert.equal(packageJson.devDependencies.electron, '^45.6.1');
  assert.equal(packageJson.devDependencies.cypress, '^15.21.2');
  assert.equal(packageJson.overrides.tar, '8.1.5');
  assert.deepEqual(lock.packages['node_modules/tar'], {
    version: '8.1.5',
    resolved: 'https://registry.npmjs.org/tar/-/tar-8.1.5.tgz',
    integrity: 'sha512-59kJNNa8gqGzB/R+qFijxZx6HY0ItDoEutkEG9BY00b4vbJ9F3QdP4jLg9LkP6sG0fPSBL9wVSCrEhFRHEbjaA==',
    dev: true,
    license: 'BlueOak-1.0.0',
    engines: { node: '>=22' },
  });
});

test('known stable parent ranges and the unresolved native rebuild risk remain explicit', () => {
  assert.equal(lock.packages['node_modules/app-builder-lib'].dependencies.tar, '^7.5.7');
  assert.equal(lock.packages['node_modules/node-gyp'].dependencies.tar, '^7.5.4');
  assert.equal(lock.packages['node_modules/@electron/rebuild'].dependencies['node-gyp'], '^12.2.0');
  assert.equal(lock.packages['node_modules/@electron/get'].version, '5.1.0');
  assert.equal(lock.packages['node_modules/@electron-internal/extract-zip'].version, '1.0.11');
  assert.equal(lock.packages['node_modules/unzipper'].version, '0.12.5');
  assert.match(status, /NO-GO/i);
  assert.match(status, /tar.{0,30}8\.1\.5/s);
  assert.match(status, /app-builder-lib/);
  assert.match(status, /node-gyp/);
  assert.match(status, /native/i);
  assert.match(status, /outside (?:the )?declared|outside the declared|outside.*semver/i);
  assert.match(status, /no compatible stable upstream/i);
  assert.match(status, /node-gyp@13\.0\.2/);
});

test('hosted validation includes strict install, dependency graph, unsigned packaging, and no publish', () => {
  assert.match(workflow, /npm ci --engine-strict/);
  assert.match(workflow, /npm ls tar electron-builder app-builder-lib node-gyp --all/);
  assert.match(workflow, /npm explain tar/);
  assert.match(workflow, /node --test --test-reporter=tap scripts\/tar-archive-extraction\.test\.mjs/);
  assert.ok(workflow.indexOf('npm ci --engine-strict') < workflow.indexOf('scripts/tar-archive-extraction.test.mjs'));
  assert.match(workflow, /desktop:dist:nsis[\s\S]*--publish never/);
  assert.match(workflow, /desktop:dist:portable[\s\S]*--publish never/);
  assert.doesNotMatch(workflow, /id-token:\s*write|packages:\s*write|publish_images:\s*true/);
  assert.doesNotMatch(workflow, /\$\{\{\s*secrets\./);
  const unitStep = workflow.match(/- name: Run assets, certification, and mobile unit tests[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  for (const script of ['test:assets:unit', 'test:cert:unit', 'test:mobile:unit']) {
    assert.match(unitStep, new RegExp(`command='${script}'`));
  }
  assert.match(unitStep, /npm run "\$command"[\s\S]*require-test-summary\.mjs/);
  const buildStep = workflow.match(/- name: Build production frontend with inert backend origin[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(buildStep, /id: frontend_build/);
  assert.match(buildStep, /steps\.install_dependencies\.outcome == 'success'/);
  assert.match(buildStep, /npm run build/);
  assert.doesNotMatch(buildStep, /tsc --noEmit|typescript-diagnostic-summary/);
  const typecheckStep = workflow.match(/- name: Capture and enforce redacted frontend TypeScript diagnostics[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(typecheckStep, /typescript-diagnostic-summary\.mjs capture/);
  assert.match(typecheckStep, /typescript-diagnostic-summary\.mjs require-clean/);
  assert.match(workflow, /typescript-diagnostic-summary\.test\.mjs/);
  assert.match(workflow, /require-test-summary\.test\.mjs/);
  assert.match(workflow, /isolated-cypress-proxy\.test\.mjs/);
  const contractJob = jobBlock('workflow-contracts');
  assert.match(contractJob, /Open3\.capture2\("git", "ls-files", "-z"/);
  assert.match(contractJob, /abort "no tracked workflow YAML files found"/);
  assert.match(contractJob, /node --test scripts\/probe-loopback-redis\.test\.mjs/);
});

test('validation workflow is dedicated-branch, read-only, credential-free, and uses pinned actions', () => {
  const contractJob = jobBlock('workflow-contracts');
  const contractCheckout = contractJob.match(/- name: Checkout source without persisted credentials[\s\S]*?(?=\n      - name:|$)/)?.[0] ?? '';
  assert.match(contractCheckout, /fetch-depth:\s*0/);
  assert.match(contractCheckout, /persist-credentials:\s*false/);
  assert.match(workflow, /push:\s*\n\s+branches:\s*\n\s+- codex\/scrolith-remote-validation-combined-20261209/);
  assert.match(workflow, /pull_request:\s*\n\s+branches:\s*\n\s+- main/);
  assert.doesNotMatch(workflow, /workflow_dispatch|pull_request_target|schedule:/);
  assert.match(workflow, /permissions:\s*\n  contents: read/);
  assert.doesNotMatch(workflow, /(?:id-token|contents|packages|actions|deployments):\s*write|write-all/);
  assert.doesNotMatch(workflow, /\$\{\{\s*secrets\.|azure\/login|aws-actions|ACTIONS_ID_TOKEN_REQUEST_TOKEN|docker push|az acr/);
  assert.doesNotMatch(workflow, /runs-on:\s*['"]?[^\n]*(?:large|\+|\d+xl)/i);
  const actions = [...workflow.matchAll(/^\s+uses:\s+([^\s]+)(.*)$/gm)];
  assert.ok(actions.length > 0);
  for (const [, action, comment] of actions) {
    assert.match(action, /@[0-9a-f]{40}$/);
    assert.match(comment, /^\s+#\s+v\d/);
  }
  assert.match(workflow, /retention-days:\s*7/);
  const candidateFrontend = jobBlock('candidate-frontend-artifact');
  assert.match(candidateFrontend, /4443d68e78064dcb03af64f622bb8503bcd8c52b/);
  assert.match(candidateFrontend, /4ba640f1ce7eb5fd6eda81030d4567e0ca4feb9e/);
  assert.match(candidateFrontend, /npm ls socket\.io-client engine\.io-client ws --all/);
  assert.match(candidateFrontend, /npm sbom --package-lock-only --sbom-format=spdx/);
  assert.match(candidateFrontend, /npm run typecheck:production/);
  assert.match(candidateFrontend, /realtime-b24c/);
  assert.doesNotMatch(candidateFrontend, /\$\{\{\s*secrets\.|azure\/login|id-token:\s*write/);
  assert.match(workflow, /node scripts\/probe-loopback-redis\.mjs --host 127\.0\.0\.1 --port 56379/);
  assert.doesNotMatch(workflow, /redis-cli -h 127\.0\.0\.1/);

  const cypressStep = workflow.match(/- name: Run the isolated local Cypress spec[\s\S]*?(?=\n  windows-desktop-packaging:)/)?.[0] ?? '';
  assert.match(cypressStep, /curl --connect-timeout 1 --max-time 1 --silent --output \/dev\/null --write-out '%\{http_code\}'/);
  assert.match(cypressStep, /if \[\[ "\$status" =~ \^\[0-9\]\{3\}\$ \]\]; then printf '%s' "\$status"; else printf '000'; fi/);
  assert.match(cypressStep, /http:\/\/127\.0\.0\.1:4173\//);
  assert.match(cypressStep, /http:\/\/127\.0\.0\.1:4174\//);
  assert.match(cypressStep, /cypress_readiness proxy_http_status=.*preview_http_status=.*proxy_alive=.*preview_alive=/);
  assert.ok(cypressStep.indexOf('cypress_readiness') < cypressStep.indexOf('npx cypress run'));
  assert.match(cypressStep, /scrolitha_workflows\.cy\.ts,cypress\/e2e\/composer_drafts\.cy\.ts/);
  assert.ok(cypressStep.indexOf('node scripts/cypress-diagnostic-summary.mjs') < cypressStep.lastIndexOf('rm -f "$preview_log" "$proxy_log" "$cypress_log"'));
  assert.match(cypressStep, /if \[\[ "\$redaction_succeeded" == true \]\]; then\s+rm -f/);
  assert.doesNotMatch(cypressStep, /cat "?\$?(?:preview|proxy|cypress)_log|tee.*(?:preview|proxy|cypress)_log/);

  const windows = jobBlock('windows-desktop-packaging');
  assert.match(windows, /ref: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/);
  assert.match(windows, /CSC_IDENTITY_AUTO_DISCOVERY:\s*'false'/);
  assert.match(windows, /--publish never/);
  assert.match(windows, /electron-rebuild\.cmd --force --sequential --types prod,optional --version 45\.6\.1/);
  assert.match(windows, /windows-desktop-startup-smoke\.mjs/);
  assert.match(windows, /Get-AuthenticodeSignature[\s\S]*NotSigned/);
  assert.doesNotMatch(windows, /CSC_LINK|CSC_KEY_PASSWORD|secrets\./i);

  const android = jobBlock('mobile-android-debug-validation');
  assert.match(android, /npx cap sync android/);
  assert.match(android, /testDebugUnitTest assembleDebug/);
  assert.match(android, /"\$apksigner_path" verify "\$apk"/);
  assert.match(android, /find "\$sdk_root\/build-tools"/);
  assert.match(android, /debug-signed-android-test-/);
  assert.doesNotMatch(android, /bundleRelease|assembleRelease|ANDROID_KEYSTORE|PLAY_STORE/i);
  const ios = jobBlock('ios-platform-availability');
  assert.match(ios, /ios_validation_status=unsupported/);
  assert.match(ios, /no_committed_ios_project_in_pinned_candidate/);
});
