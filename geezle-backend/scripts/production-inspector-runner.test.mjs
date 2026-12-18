import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const runnerPath = resolve(repositoryRoot, 'deploy', 'postgres', 'run-production-inspector.sh');
const shellPath = process.platform === 'win32'
  ? null
  : (process.env.SCROLITH_INSPECTOR_TEST_SHELL || '/bin/sh');

const safePgEnvironment = (path) => ({
  PATH: path,
  PGHOST: 'psql-scrolith-prod-sea-2026.postgres.database.azure.com',
  PGPORT: '5432',
  PGDATABASE: 'scrolith',
  PGUSER: 'scrolith_inspector',
  PGSSLMODE: 'verify-full',
  PGSSLROOTCERT: '/etc/ssl/certs/ca-certificates.crt',
  PGPASSWORD: 'synthetic-test-only-not-a-real-credential',
});

async function runWrapper(fakePsqlBody) {
  const tempRoot = await mkdtemp(resolve(os.tmpdir(), 'scrolith-inspector-wrapper-'));
  try {
    const binRoot = resolve(tempRoot, 'bin');
    await mkdir(binRoot);
    const psqlPath = resolve(binRoot, 'psql');
    const fakePsql = `#!/bin/sh\n${fakePsqlBody}\n`;
    await writeFile(psqlPath, fakePsql, { encoding: 'utf8', flag: 'wx' });
    await chmod(psqlPath, 0o700);

    const env = safePgEnvironment(`${binRoot}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH ?? ''}`);
    const result = spawnSync(shellPath, [runnerPath], {
      cwd: repositoryRoot,
      env,
      encoding: 'utf8',
      timeout: 10_000,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    });
    return {
      status: result.status,
      error: result.error,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
    };
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

test('successful wrapper emits only the complete report and no psql stderr', {
  skip: shellPath ? false : 'a POSIX shell is required; CI sets SCROLITH_INSPECTOR_TEST_SHELL=/bin/sh',
}, async () => {
  const report = 'INSPECTOR_REPORT_BEGIN\nsynthetic metadata summary\nINSPECTOR_REPORT_END\n';
  const result = await runWrapper(
    `printf '%s' '${report.replaceAll("'", "'\\''")}'\nprintf '%s\\n' 'synthetic psql stderr must be suppressed' >&2`,
  );

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, report);
  assert.equal(result.stderr, '');
});

test('failed wrapper emits no partial report or psql stderr and preserves failure status', {
  skip: shellPath ? false : 'a POSIX shell is required; CI sets SCROLITH_INSPECTOR_TEST_SHELL=/bin/sh',
}, async () => {
  const result = await runWrapper(
    "printf '%s\\n' 'PARTIAL_INSPECTION_REPORT_MUST_NOT_ESCAPE'\nprintf '%s\\n' 'synthetic psql failure detail must be suppressed' >&2\nexit 23",
  );

  assert.equal(result.error, undefined);
  assert.equal(result.status, 23);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
});

test('wrapper contract keeps the report buffered until psql succeeds', async () => {
  const source = await readFile(runnerPath, 'utf8');
  assert.match(source, /psql -X -q -w -v ON_ERROR_STOP=1 --file=\/opt\/scrolith\/inspect\.sql >"\$report_file" 2>\/dev\/null/);
  assert.match(source, /then\n  cat "\$report_file"\nelse\n  exit \$\?/);
  assert.doesNotMatch(source, /set -x|\btee\s/);
});

test('inspector image is a pinned non-root PostgreSQL 17 client-only runtime', async () => {
  const dockerfile = await readFile(resolve(repositoryRoot, 'deploy', 'postgres', 'inspector.Dockerfile'), 'utf8');

  assert.match(dockerfile, /FROM alpine:3\.24\.4@sha256:0f49f331d9212aff11b932863be4eb01cdf962969aa86dab7d1ee21ac6f5f52b/);
  assert.match(dockerfile, /postgresql17-client=\$\{POSTGRESQL17_CLIENT_VERSION\}/);
  assert.match(dockerfile, /CA_CERTIFICATES_BUNDLE_VERSION=20261020-r0/);
  assert.match(dockerfile, /POSTGRESQL17_CLIENT_VERSION=17\.12-r0/);
  assert.match(dockerfile, /openssl_version='3\.5\.10-r0'/);
  assert.match(dockerfile, /openssl_repository='https:\/\/dl-cdn\.alpinelinux\.org\/alpine\/v3\.24\/main\/x86_64'/);
  assert.match(dockerfile, /libcrypto3_sha512='120bf59132e9c31a55bb04ca520621d1a521f3f3936aaa5ccece9de4ed43b7e71326db91b2e5b4cc359e9486b7a526ae0b56bb9971c210ca0371de8ac7f78e17'/);
  assert.match(dockerfile, /libssl3_sha512='aaabf6a796c42ebe151492b1ac122a839cddb44b5c499bdaaebbb6e9ab11ad744ad43559cd3be9b8ff57c0a97328819447253b16e1cc7e1f6e7473a24533d616'/);
  assert.match(dockerfile, /busybox_version='1\.37\.0-r35'/);
  assert.match(dockerfile, /busybox_sha512='df847edccc5161e004e9253ee97d001ab8e8b5c41436cbb6de997f6b85bc091a624328e01a6b5b85176d1a77187aa7ff67f4e4565b5357c805cd57ace5413fea'/);
  assert.match(dockerfile, /busybox_binsh_sha512='5f07a57e45edbcbf7dd59c6430189e43f10952965be10122187e9f5230192569750ac815bf0459f1f677fa64655d0ca00202977923fa64b207da9bc94ca32cbc'/);
  assert.match(dockerfile, /ssl_client_sha512='40baa2d935b9e6be083e14d1d7f42fee55f5fd618c3852272ca8da049e6ca4d5693dfffe9231d01b7dcf4083327fe8a1d0c1bdbe1118976e65974dbffb3b4705'/);
  assert.match(dockerfile, /ZLIB_RUNTIME_VERSION=1\.4-r0/);
  assert.match(dockerfile, /wget -O "\$openssl_apk_dir\/libcrypto3\.apk"[\s\S]*libcrypto3-\$\{openssl_version\}\.apk/);
  assert.match(dockerfile, /wget -O "\$openssl_apk_dir\/libssl3\.apk"[\s\S]*libssl3-\$\{openssl_version\}\.apk/);
  assert.match(dockerfile, /libcrypto3_sha512[\s\S]*sha512sum -c -/);
  assert.match(dockerfile, /libssl3_sha512[\s\S]*sha512sum -c -/);
  assert.match(dockerfile, /busybox_sha512[\s\S]*sha512sum -c -/);
  assert.match(dockerfile, /busybox_binsh_sha512[\s\S]*sha512sum -c -/);
  assert.match(dockerfile, /ssl_client_sha512[\s\S]*sha512sum -c -/);
  assert.match(dockerfile, /apk add --no-cache[\s\S]*"\$openssl_apk_dir\/libcrypto3\.apk"[\s\S]*"\$openssl_apk_dir\/libssl3\.apk"[\s\S]*"\$openssl_apk_dir\/busybox\.apk"[\s\S]*"\$openssl_apk_dir\/busybox-binsh\.apk"[\s\S]*"\$openssl_apk_dir\/ssl_client\.apk"/);
  assert.match(dockerfile, /assert_apk_version\(\)[\s\S]*\/lib\/apk\/db\/installed/);
  assert.match(dockerfile, /assert_apk_version libcrypto3 "\$openssl_version"/);
  assert.match(dockerfile, /assert_apk_version libssl3 "\$openssl_version"/);
  assert.match(dockerfile, /assert_apk_version busybox "\$busybox_version"/);
  assert.match(dockerfile, /assert_apk_version busybox-binsh "\$busybox_version"/);
  assert.match(dockerfile, /assert_apk_version ssl_client "\$busybox_version"/);
  assert.doesNotMatch(dockerfile, /--allow-untrusted|--no-check-certificate/);
  assert.doesNotMatch(dockerfile, /3\.5\.9-r[01]/);
  assert.match(dockerfile, /"zlib=\$\{ZLIB_RUNTIME_VERSION\}"/);
  assert.match(dockerfile, /test -r \/etc\/ssl\/certs\/ca-certificates\.crt/);
  assert.match(dockerfile, /if apk info -e postgresql17[^\n]*; then exit 1; fi/);
  assert.match(dockerfile, /test ! -e \/usr\/libexec\/postgresql17\/postgres/);
  assert.match(dockerfile, /USER 10001:10001/);
  assert.match(dockerfile, /test "\$\(id -u\)" = 10001/);
  assert.match(dockerfile, /! command -v pg_dump/);
  assert.match(dockerfile, /ENTRYPOINT \["\/bin\/sh", "\/opt\/scrolith\/run-inspector\.sh"\]/);
  assert.doesNotMatch(dockerfile, /FROM postgres:|gosu|PGPASSWORD|DATABASE_URL/);
});

test('CI scans the exact linux/amd64 OCI manifest from a validated layout directory', async () => {
  const workflow = await readFile(resolve(repositoryRoot, '.github', 'workflows', 'production-inspector-pr.yml'), 'utf8');
  assert.match(workflow, /extract-inspector-oci-layout\.py/);
  assert.match(workflow, /platform_digest="\$\(python3[\s\S]*platformManifestDigest/);
  assert.match(workflow, /PLATFORM_MANIFEST_DIGEST: \$\{\{ steps\.image\.outputs\.platform_manifest_digest \}\}/);
  assert.match(workflow, /oci_archive="\$RUNNER_TEMP\/scrolith-production-inspector\.oci\.tar"[\s\S]*oci_layout="\$RUNNER_TEMP\/scrolith-production-inspector-oci-layout"/);
  assert.match(workflow, /extract-inspector-oci-layout\.py\s+\\\n\s+"\$oci_archive" "\$oci_layout"/);
  assert.match(workflow, /--input "\$oci_layout"[\s\S]*--platform linux\/amd64/);
  assert.match(workflow, /--severity UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL/);
  assert.match(workflow, /'noSuppressions': True/);
});
