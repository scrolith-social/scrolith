import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  EXPECTED_BUILD_SOURCES,
  FRONTEND_SHA,
  ROOT_SHA,
  expectedImages,
  sourceImageLocalTag,
  validateHandoff,
  validateHandoffForExpectedSource,
} from './kyc-candidate-oci-handoff.mjs';

const columns = [
  'key', 'repository', 'local_tag', 'archive_sha256', 'index_digest',
  'platform_manifest_digest', 'config_digest', 'source_image', 'archive_file',
  'sbom_sha256', 'scan_summary_sha256', 'scan_input_identity_sha256',
];
const digest = (value) => createHash('sha256').update(value).digest('hex');
const REVIEWED_SOURCE_SHA = 'c45ae40c8f054abd35c8698f838056be9122663d';
const PREVIOUS_SOURCE_SHA = '18b574e454f6d48e4eb7c79656a87d822bef3c5b';

function createHandoff({
  findingsFor,
  omitBuildxConfig = false,
  wrongBuildxConfig = false,
  wrongScanInputDigest = false,
  wrongScanInputReference = false,
  wrongBridgeSource = false,
  wrongMigratorDisposition = false,
  wrongMigratorFinding = false,
  rootSha = ROOT_SHA,
  tagSourceSha = rootSha,
  wrongRepositoryFor = null,
  wrongIndexDigest = false,
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'kyc-oci-handoff-'));
  const evidenceDir = join(root, 'evidence');
  const archiveDir = join(root, 'archives');
  mkdirSync(evidenceDir);
  mkdirSync(archiveDir);
  writeFileSync(join(evidenceDir, 'source-verification.txt'),
    `root_commit=${rootSha}\nfrontend_gitlink=${FRONTEND_SHA}\n`);

  const rows = [columns.join('\t')];
  for (const [key, repository] of expectedImages) {
    const expectedBuildSource = EXPECTED_BUILD_SOURCES[key];
    const wrongBridge = wrongBridgeSource && key === 'clamav-tls-bridge';
    const buildSource = wrongBridge
      ? 'golang:1.27.4-alpine3.24@sha256:ea30e25680a5470bac02b08bb0e0a735fb75bd0ab7d431b9b95ee0abef362586'
      : expectedBuildSource.provenance;
    const rowSource = wrongBridge ? buildSource : expectedBuildSource.row;
    const archive = Buffer.from(`synthetic OCI archive bytes for ${key}`);
    const archiveSha = digest(archive);
    writeFileSync(join(archiveDir, `${key}.tar`), archive);

    const configDigest = `sha256:${digest(`${key}:config`)}`;
    const indexDigest = `sha256:${digest(`${key}:index`)}`;
    const platformDigest = `sha256:${digest(`${key}:platform`)}`;
    const sbomPath = join(evidenceDir, `${key}-sbom.cdx.json`);
    writeFileSync(sbomPath, JSON.stringify({ bomFormat: 'CycloneDX', image: key }));
    const sbomSha = digest(readFileSync(sbomPath));

    const findings = key === 'migrator' ? [{
      ID: wrongMigratorFinding ? 'DS-0027' : 'DS-0026',
      Type: 'Dockerfile Security Check',
      Title: 'No HEALTHCHECK defined',
      Severity: 'LOW',
      Resolution: 'Add HEALTHCHECK instruction in Dockerfile',
    }] : [];
    const findingCounts = findingsFor?.(key) ?? (key === 'migrator'
      ? { vulnerabilities: 0, misconfigurations: 1, secrets: 0 }
      : { vulnerabilities: 0, misconfigurations: 0, secrets: 0 });
    const summary = {
      schemaVersion: 2,
      sourceReportSha256: digest(`${key}:report`),
      findingCounts,
      results: findings.length > 0
        ? [{ Target: 'backend.Dockerfile', Class: 'config', Type: 'dockerfile', Misconfigurations: findings }]
        : [],
    };
    const summaryPath = join(evidenceDir, `${key}-image-redacted.json`);
    writeFileSync(summaryPath, JSON.stringify(summary));
    const summarySha = digest(readFileSync(summaryPath));
    const policyDisposition = key === 'migrator'
      ? {
        schemaVersion: 1,
        image: key,
        decision: 'pass',
        disposition: 'accepted_one_shot_migrator_DS-0026',
        findingCounts,
        acceptedFinding: {
          id: wrongMigratorDisposition ? 'DS-0027' : 'DS-0026',
          type: 'Dockerfile Security Check',
          severity: 'LOW',
          title: 'No HEALTHCHECK defined',
        },
        rationale: 'The one-shot migration job reports success or failure through its process exit code; a Docker HEALTHCHECK would not provide a useful job outcome.',
        reviewBy: '2027-03-04',
      }
      : {
        schemaVersion: 1,
        image: key,
        decision: 'pass',
        disposition: 'no_findings',
        findingCounts,
      };
    writeFileSync(join(evidenceDir, `${key}-image-policy-disposition.json`), JSON.stringify(policyDisposition));
    writeFileSync(join(evidenceDir, `${key}-image-scan-status.txt`), 'scanner_exit_code=0\n');

    writeFileSync(join(evidenceDir, `${key}-source-image-provenance.json`), JSON.stringify({
      schemaVersion: 1,
      source: { rootCommit: rootSha, frontendGitlink: FRONTEND_SHA },
      build: { sourceImage: buildSource },
      artifact: {
        ociArchiveSha256: archiveSha,
        ociIndexDigest: indexDigest,
        platformManifestDigest: platformDigest,
        configDigest,
      },
    }));
    const metadata = {
      'containerimage.digest': indexDigest,
      'containerimage.descriptor': { digest: indexDigest, mediaType: 'application/vnd.oci.image.index.v1+json' },
    };
    if (!omitBuildxConfig) {
      metadata['containerimage.config.digest'] = wrongBuildxConfig && key === 'api'
        ? `sha256:${'0'.repeat(64)}`
        : configDigest;
    }
    writeFileSync(join(evidenceDir, `${key}-buildx-metadata.json`), JSON.stringify(metadata));

    const localTag = sourceImageLocalTag(key, '12345', '1', tagSourceSha);
    const scanInputIdentityPath = join(evidenceDir, `${key}-scan-input-identity.json`);
    writeFileSync(scanInputIdentityPath, JSON.stringify({
      schemaVersion: 1,
      inputType: 'oci-layout-directory',
      reference: wrongScanInputReference && key === 'api'
        ? 'another-image-tag'
        : localTag.slice('kyc-candidate-local:'.length),
      archiveSha256: archiveSha,
      platformManifestDigest: platformDigest,
      scanInputManifestDigest: wrongScanInputDigest && key === 'api'
        ? `sha256:${'0'.repeat(64)}`
        : platformDigest,
      ociLayoutIndexSha256: digest(`${key}:layout-index`),
    }));
    const scanInputIdentitySha = digest(readFileSync(scanInputIdentityPath));

    rows.push([
      key, wrongRepositoryFor === key ? 'scrolith/unapproved-repository' : repository, localTag, archiveSha,
      wrongIndexDigest && key === 'api' ? `sha256:${digest('tampered-api-index')}` : indexDigest,
      platformDigest, configDigest, rowSource, `${key}.tar`, sbomSha, summarySha, scanInputIdentitySha,
    ].join('\t'));
  }
  writeFileSync(join(evidenceDir, 'local-images.tsv'), `${rows.join('\n')}\n`);
  return { root, evidenceDir, archiveDir };
}

test('publisher handoff accepts six exact image artifacts with the review-bounded one-shot migrator exception', async () => {
  const fixture = createHandoff();
  try {
    assert.deepEqual(await validateHandoff(fixture.evidenceDir, fixture.archiveDir), { validatedImages: 6 });
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('candidate local image tags derive their source suffix from the validated full root SHA', async () => {
  assert.equal(
    sourceImageLocalTag('api', '12345', '1', REVIEWED_SOURCE_SHA),
    'kyc-candidate-local:api-12345-1-c45ae40c',
  );
  const fixture = createHandoff({ rootSha: REVIEWED_SOURCE_SHA });
  try {
    assert.deepEqual(
      await validateHandoffForExpectedSource(fixture.evidenceDir, fixture.archiveDir, REVIEWED_SOURCE_SHA),
      { validatedImages: 6 },
    );
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('handoff rejects old-source evidence and tags whose suffix disagrees with the validated source', async () => {
  for (const fixtureOptions of [
    { rootSha: PREVIOUS_SOURCE_SHA },
    { rootSha: REVIEWED_SOURCE_SHA, tagSourceSha: PREVIOUS_SOURCE_SHA },
  ]) {
    const fixture = createHandoff(fixtureOptions);
    try {
      await assert.rejects(
        validateHandoffForExpectedSource(fixture.evidenceDir, fixture.archiveDir, REVIEWED_SOURCE_SHA),
        /evidence is invalid/,
      );
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  }
});

test('the six image identities stay bound to their approved repositories', async () => {
  assert.deepEqual(expectedImages, [
    ['api', 'scrolith/kyc-api'],
    ['migrator', 'scrolith/kyc-migrator'],
    ['frontend', 'scrolith/kyc-frontend-candidate'],
    ['clamav', 'scrolith/clamav'],
    ['clamav-tls-bridge', 'scrolith/clamav-tls-bridge'],
    ['redis', 'scrolith/kyc-redis'],
  ]);
  const fixture = createHandoff({ wrongRepositoryFor: 'api' });
  try {
    await assert.rejects(validateHandoff(fixture.evidenceDir, fixture.archiveDir), /evidence is invalid/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('publisher handoff rejects a tampered OCI index digest', async () => {
  const fixture = createHandoff({ wrongIndexDigest: true });
  try {
    await assert.rejects(validateHandoff(fixture.evidenceDir, fixture.archiveDir), /evidence is invalid/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('publisher handoff accepts only the exact patched Go source image for the scanner bridge', async () => {
  const expectedBridgeSource = 'golang:1.27.5-alpine3.24@sha256:36cfc34f83827376c65008785f9be4be7928cfc9ac6c211f891b5380c15e4f5c';
  assert.deepEqual(EXPECTED_BUILD_SOURCES['clamav-tls-bridge'], {
    row: expectedBridgeSource,
    provenance: expectedBridgeSource,
  });
  const fixture = createHandoff();
  try {
    assert.deepEqual(await validateHandoff(fixture.evidenceDir, fixture.archiveDir), { validatedImages: 6 });
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('publisher handoff rejects a different scanner bridge build source image', async () => {
  const fixture = createHandoff({ wrongBridgeSource: true });
  try {
    await assert.rejects(validateHandoff(fixture.evidenceDir, fixture.archiveDir), /evidence is invalid/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('publisher handoff accepts OCI Buildx metadata when the optional config digest field is absent', async () => {
  const fixture = createHandoff({ omitBuildxConfig: true });
  try {
    assert.deepEqual(await validateHandoff(fixture.evidenceDir, fixture.archiveDir), { validatedImages: 6 });
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('publisher handoff rejects a present Buildx config digest that conflicts with the archive identity', async () => {
  const fixture = createHandoff({ wrongBuildxConfig: true });
  try {
    await assert.rejects(validateHandoff(fixture.evidenceDir, fixture.archiveDir), /evidence is invalid/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('publisher handoff rejects a changed archive after its build and scan evidence was recorded', async () => {
  const fixture = createHandoff();
  try {
    writeFileSync(join(fixture.archiveDir, 'api.tar'), 'changed archive bytes');
    await assert.rejects(validateHandoff(fixture.evidenceDir, fixture.archiveDir), /evidence is invalid/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('publisher handoff rejects an OCI scan layout whose manifest differs from the archive platform digest', async () => {
  const fixture = createHandoff({ wrongScanInputDigest: true });
  try {
    await assert.rejects(validateHandoff(fixture.evidenceDir, fixture.archiveDir), /evidence is invalid/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('publisher handoff rejects a scan-input tag that differs from the built archive tag', async () => {
  const fixture = createHandoff({ wrongScanInputReference: true });
  try {
    await assert.rejects(validateHandoff(fixture.evidenceDir, fixture.archiveDir), /evidence is invalid/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('publisher handoff rejects scan-input identity evidence changed after the TSV handoff hash', async () => {
  const fixture = createHandoff();
  try {
    writeFileSync(join(fixture.evidenceDir, 'redis-scan-input-identity.json'), '{"schemaVersion":1}');
    await assert.rejects(validateHandoff(fixture.evidenceDir, fixture.archiveDir), /evidence is invalid/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('publisher handoff rejects a scan report with findings even when its hash matches the handoff row', async () => {
  const fixture = createHandoff({
    findingsFor: (key) => key === 'redis'
      ? { vulnerabilities: 1, misconfigurations: 0, secrets: 0 }
      : key === 'migrator'
        ? { vulnerabilities: 0, misconfigurations: 1, secrets: 0 }
        : { vulnerabilities: 0, misconfigurations: 0, secrets: 0 },
  });
  try {
    await assert.rejects(validateHandoff(fixture.evidenceDir, fixture.archiveDir), /evidence is invalid/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('publisher handoff rejects a migrator policy disposition that accepts a different finding', async () => {
  const fixture = createHandoff({ wrongMigratorDisposition: true });
  try {
    await assert.rejects(validateHandoff(fixture.evidenceDir, fixture.archiveDir), /evidence is invalid/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('publisher handoff rejects a different misconfiguration in the one-shot migrator image', async () => {
  const fixture = createHandoff({ wrongMigratorFinding: true });
  try {
    await assert.rejects(validateHandoff(fixture.evidenceDir, fixture.archiveDir), /evidence is invalid/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('publisher handoff rejects scanner failures, altered SBOMs, and source-provenance mismatches', async () => {
  for (const mutation of ['status', 'sbom', 'source']) {
    const fixture = createHandoff();
    try {
      if (mutation === 'status') {
        writeFileSync(join(fixture.evidenceDir, 'frontend-image-scan-status.txt'), 'scanner_exit_code=1\nfindings_or_scanner_failure=true\n');
      } else if (mutation === 'sbom') {
        writeFileSync(join(fixture.evidenceDir, 'clamav-sbom.cdx.json'), 'changed SBOM');
      } else {
        const path = join(fixture.evidenceDir, 'migrator-source-image-provenance.json');
        const record = JSON.parse(readFileSync(path, 'utf8'));
        record.source.rootCommit = '0'.repeat(40);
        writeFileSync(path, JSON.stringify(record));
      }
      await assert.rejects(validateHandoff(fixture.evidenceDir, fixture.archiveDir), /evidence is invalid/);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  }
});
