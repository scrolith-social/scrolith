import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = path => readFile(resolve(root, path), 'utf8');

test('production runtime uses pinned supported Node builder and signed minimal Distroless Node 26', async () => {
  const dockerfile = await read('security/api-promotion-broker/Dockerfile');
  const workflow = await read('.github/workflows/api-promotion-broker-container-validation.yml');
  const pkg = JSON.parse(await read('security/api-promotion-broker/package.json'));
  const lock = JSON.parse(await read('security/api-promotion-broker/package-lock.json'));

  assert.match(dockerfile, /^FROM node:26\.15\.0-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS dependencies$/m);
  assert.match(dockerfile, /^FROM gcr\.io\/distroless\/nodejs26-debian13:nonroot@sha256:98f3e55809fbef854a14bbcfc7a83e70906ff818643b60ff1c997a1c9ff49ac9 AS runtime$/m);
  assert.match(workflow, /cosign verify[\s\S]*certificate-oidc-issuer https:\/\/accounts\.google\.com[\s\S]*keyless@distroless\.iam\.gserviceaccount\.com/);
  assert.match(workflow, /881c63bd87e38389154debd8331404ce7ca8a3ab/);
  assert.match(workflow, /--build-arg "VCS_REF=\$SOURCE_SHA"/);
  assert.match(workflow, /--build-arg "SOURCE_DATE_EPOCH=\$SOURCE_DATE_EPOCH"/);
  assert.match(dockerfile, /npm ci --omit=dev --ignore-scripts --no-audit --no-fund --registry=https:\/\/registry\.npmjs\.org/);
  assert.match(dockerfile, /npm cache clean --force/);
  assert.match(dockerfile, /^USER 65532:65532$/m);
  assert.match(dockerfile, /^CMD \["src\/runtime-composition\.mjs"\]$/m);
  assert.doesNotMatch(dockerfile, /^ENTRYPOINT/m);
  assert.match(pkg.engines.node, /26/);
  assert.equal(lock.packages[''].engines.node, pkg.engines.node);
  assert.match(dockerfile, /^COPY --from=dependencies --chown=65532:65532 \/app\/node_modules \.\/node_modules$/m);
  assert.match(dockerfile, /^COPY --from=dependencies --chown=65532:65532 \/app\/src \.\/src$/m);
  const runtimeStage = dockerfile.split(/^FROM .* AS runtime$/m).at(-1);
  assert.ok(runtimeStage, 'Distroless runtime stage must be present');
  assert.doesNotMatch(runtimeStage, /^COPY .*package(?:-lock)?\.json/m);
  assert.match(dockerfile, /^EXPOSE 8080$/m);
  assert.match(dockerfile, /org\.opencontainers\.image\.source="https:\/\/github\.com\/scrolith-social\/scrolith"/);
  assert.match(workflow, /--build-arg "VCS_REF=\$SOURCE_SHA"/);
  assert.match(workflow, /--build-arg "VCS_REF=\$SOURCE_SHA"/);
  assert.doesNotMatch(dockerfile, /(?:GITHUB_APP_PRIVATE_KEY|DATABASE_URL|AZURE_CLIENT_SECRET|BEGIN [A-Z ]+ PRIVATE KEY)/i);
});

test('dependency install requires node ownership, an actual non-root write probe and a writable home', async () => {
  const dockerfile = (await read('security/api-promotion-broker/Dockerfile')).replace(/[ \t]*\\\r?\n\s*/g, ' ');
  const [builder, runtime] = dockerfile.split(/^FROM .* AS runtime$/m);
  const instructions = builder.split(/\r?\n/).filter(line => line && !line.startsWith('#'));
  assert.deepEqual(instructions.slice(1, 5), [
    'WORKDIR /app', 'COPY --chown=node:node package.json package-lock.json ./',
    'RUN chown node:node /app', 'USER node',
  ]);
  assert.match(instructions[5], /^RUN test "\$\(id -un\)" = node && test "\$\(id -u\)" -ne 0 .*stat -c '%u:%g' \/app.*test -w \/app && mkdir node_modules && rmdir node_modules .*BROKER_WORKDIR_DENIED.*exit 1/);
  assert.match(instructions[6], /^RUN test -w "\$HOME".*BROKER_HOME_DENIED.*exit 1/);
  assert.match(instructions[7], /^RUN test -w \/app && test -w "\$HOME" && npm ci .*&& \{ npm cache clean --force .*BROKER_CACHE_CLEAN_FAILED.*exit "\$rc"/);
  assert.equal(instructions[8], 'COPY --chown=node:node src ./src');
  assert.equal((builder.match(/\bnpm ci\b/g) ?? []).length, 1);
  assert.doesNotMatch(dockerfile, /chmod\s+777|strict-ssl=false|NODE_TLS_REJECT_UNAUTHORIZED/);
  assert.deepEqual(runtime.match(/^USER .*$/gm), ['USER 65532:65532']);
  assert.equal((runtime.match(/^COPY /gm) ?? []).length, 2);
  assert.doesNotMatch(runtime, /^RUN /m);
});

test('the CI control probes only the uncorrected directory and cannot export an image', async () => {
  const workflow = await read('.github/workflows/api-promotion-broker-container-validation.yml');
  const probe = workflow.slice(workflow.indexOf('- name: Probe dependency'), workflow.indexOf('- name: Build source-bound'));
  assert.ok(probe.includes("sed '/^RUN chown node:node \\/app$/,$d' Dockerfile"));
  assert.match(probe, /USER node[\s\S]*fs\.mkdirSync\("\/app\/node_modules"\)[\s\S]*EACCES[\s\S]*statSync\("\/app"\)\.uid/);
  assert.match(probe, /--network none --platform linux\/amd64[\s\S]*--output type=cacheonly/);
  assert.doesNotMatch(probe, /npm ci|--push|--load|cat "\$probe"/);
  assert.match(workflow, /exit "\$oci_rc"[\s\S]*dependency_after_chown=node_owner_nonroot_mkdir_passed[\s\S]*exit "\$runtime_rc"/);
  assert.doesNotMatch(workflow, /continue-on-error:\s*true/);
});

test('locked production runtime dependencies do not require native add-ons or lifecycle scripts', async () => {
  const lock = JSON.parse(await read('security/api-promotion-broker/package-lock.json'));
  const nativeOrLifecycle = Object.entries(lock.packages ?? {}).filter(([name, entry]) =>
    name && (entry.hasInstallScript || entry.os || entry.cpu || /node-gyp|node-pre-gyp|prebuild|\.node$/i.test(name)));
  assert.deepEqual(nativeOrLifecycle, []);
});

test('Docker archive smoke build and release OCI build are separate, deterministic, and parity-checked', async () => {
  const workflow = await read('.github/workflows/api-promotion-broker-container-validation.yml');
  const dockerBuilds = workflow.slice(workflow.indexOf('- name: Build source-bound')).match(/docker buildx build/g) ?? [];
  assert.equal(dockerBuilds.length, 2);
  assert.match(workflow, /type=oci,dest=\$OCI_ARCHIVE/);
  assert.match(workflow, /type=docker,dest=\$RUNTIME_ARCHIVE/);
  assert.match(workflow, /--provenance=mode=max/);
  assert.match(workflow, /--sbom=true/);
  assert.match(workflow, /--provenance=false/);
  assert.match(workflow, /--sbom=false/);
  assert.match(workflow, /--runtime-archive "\$RUNTIME_ARCHIVE" --runtime-tag "\$IMAGE_TAG"/);
  assert.match(workflow, /docker image load --input "\$RUNTIME_ARCHIVE" --platform linux\/amd64/);
  assert.match(workflow, /oci_docker_archive_parity=passed/);
  assert.doesNotMatch(workflow, /--output[^\n]*type=oci[\s\S]{0,300}--output[^\n]*type=docker/);
  assert.doesNotMatch(workflow, /--load\b/);
});

test('runtime smoke validates the exact Node, CA, SDK, health routes, fail-closed path, and no network', async () => {
  const smoke = await read('security/api-promotion-broker/test/container_runtime_smoke.mjs');
  const workflow = await read('.github/workflows/api-promotion-broker-container-validation.yml');
  for (const sdk of ['@azure/data-tables', '@azure/identity', '@azure/keyvault-secrets', '@azure/storage-blob', '@azure/storage-queue']) {
    assert.ok(smoke.includes(sdk));
  }
  assert.match(smoke, /process\.getuid\?\.\(\)/);
  assert.match(smoke, /process\.getgid\?\.\(\)/);
  assert.match(smoke, /'npm', 'npx', 'corepack', 'node-gyp', 'make', 'gcc', 'g\+\+'/);
  assert.match(smoke, /existsSync\(prefix \+ '\/bin\/' \+ tool\), false/);
  assert.match(smoke, /ca-certificates\.crt/);
  assert.match(smoke, /\/healthz/);
  assert.match(smoke, /\/readyz/);
  assert.match(smoke, /SERVICE_UNAVAILABLE/);
  assert.match(smoke, /AUTH_REQUIRED/);
  assert.match(workflow, /--network none --read-only/);
  assert.match(workflow, /--cap-drop ALL --security-opt=no-new-privileges:true/);
  assert.match(workflow, /container_runtime_smoke\.mjs/);
});

test('PR validation is credential-free, scans all severities, and publishes no artifact on findings', async () => {
  const caller = await read('.github/workflows/api-promotion-broker-validation.yml');
  const reusable = await read('.github/workflows/api-promotion-broker-container-validation.yml');
  assert.match(caller, /node-version:\s*\['24\.24\.0',\s*'26\.15\.0'\]/);
  assert.match(caller, /container-validation:[\s\S]*?needs:\s*offline-validation/);
  assert.match(reusable, /permissions:\s*\n\s+contents:\s*read/);
  assert.match(reusable, /--config= --ignorefile= --secret-config=/);
  assert.match(reusable, /--scanners vuln,misconfig,secret/);
  assert.match(reusable, /--severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL/);
  assert.match(reusable, /--exit-code 1/);
  assert.match(reusable, /if: success\(\) && steps\.identity\.outcome == 'success' && steps\.runtime-smoke\.outcome == 'success' && steps\.scan\.outcome == 'success' && steps\.sbom\.outcome == 'success'/);
  assert.doesNotMatch(reusable, /id-token:\s*write|azure\/login|az\s+login|docker\/login|secrets\.|secrets:|--push|publish_to_production_acr|deploy_to_production_api/i);
});
