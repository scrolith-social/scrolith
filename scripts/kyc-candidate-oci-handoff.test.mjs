import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { FRONTEND_SHA, ROOT_SHA, expectedImages, validateHandoff } from './kyc-candidate-oci-handoff.mjs';

const columns = [
  'key', 'repository', 'local_tag', 'archive_sha256', 'index_digest',
  'platform_manifest_digest', 'config_digest', 'source_image', 'archive_file',
  'sbom_sha256', 'scan_summary_sha256', 'scan_input_identity_sha256',
];
const digest = (value) => createHash('sha256').update(value).digest('hex');

function createHandoff({ findingsFor, omitBuildxConfig = false, wrongBuildxConfig = false, wrongScanInputDigest = false, wrongScanInputReference = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'kyc-oci-handoff-'));
  const evidenceDir = join(root, 'evidence');
  const archiveDir = join(root, 'archives');
  mkdirSync(evidenceDir);
  mkdirSync(archiveDir);
  writeFileSync(join(evidenceDir, 'source-verification.txt'),
    `root_commit=${ROOT_SHA}\nfrontend_gitlink=${FRONTEND_SHA}\n`);

  const rows = [columns.join('\t')];
  for (const [key, repository] of expectedImages) {
    const archive = Buffer.from(`synthetic OCI archive bytes for ${key}`);
    const archiveSha = digest(archive);
    writeFileSync(join(archiveDir, `${key}.tar`), archive);

    const configDigest = `sha256:${digest(`${key}:config`)}`;
    const indexDigest = `sha256:${digest(`${key}:index`)}`;
    const platformDigest = `sha256:${digest(`${key}:platform`)}`;
    const sbomPath = join(evidenceDir, `${key}-sbom.cdx.json`);
    writeFileSync(sbomPath, JSON.stringify({ bomFormat: 'CycloneDX', image: key }));
    const sbomSha = digest(readFileSync(sbomPath));

    const summary = {
      schemaVersion: 2,
      sourceReportSha256: digest(`${key}:report`),
      findingCounts: findingsFor?.(key) ?? { vulnerabilities: 0, misconfigurations: 0, secrets: 0 },
      results: [],
    };
    const summaryPath = join(evidenceDir, `${key}-image-redacted.json`);
    writeFileSync(summaryPath, JSON.stringify(summary));
    const summarySha = digest(readFileSync(summaryPath));
    writeFileSync(join(evidenceDir, `${key}-image-scan-status.txt`), 'scanner_exit_code=0\n');

    writeFileSync(join(evidenceDir, `${key}-source-image-provenance.json`), JSON.stringify({
      schemaVersion: 1,
      source: { rootCommit: ROOT_SHA, frontendGitlink: FRONTEND_SHA },
      build: { sourceImage: key === 'redis'
        ? 'redis:7.4.12-alpine3.22@sha256:e4ee3e03ce8f75471f40937a7c6b2b0e500390b6812fcdf5cb32c01295ded446'
        : null },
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

    const localTag = `kyc-candidate-local:${key}-12345-1-eee4fa18`;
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
      key, repository, localTag, archiveSha,
      indexDigest, platformDigest, configDigest, key === 'redis'
        ? 'redis:7.4.12-alpine3.22@sha256:e4ee3e03ce8f75471f40937a7c6b2b0e500390b6812fcdf5cb32c01295ded446'
        : 'none', `${key}.tar`, sbomSha, summarySha, scanInputIdentitySha,
    ].join('\t'));
  }
  writeFileSync(join(evidenceDir, 'local-images.tsv'), `${rows.join('\n')}\n`);
  return { root, evidenceDir, archiveDir };
}

test('publisher handoff accepts exactly six archives bound to zero-finding scans, SBOMs, metadata, and source provenance', async () => {
  const fixture = createHandoff();
  try {
    assert.deepEqual(await validateHandoff(fixture.evidenceDir, fixture.archiveDir), { validatedImages: 6 });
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
      : { vulnerabilities: 0, misconfigurations: 0, secrets: 0 },
  });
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
