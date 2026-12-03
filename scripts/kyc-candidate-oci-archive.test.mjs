import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { summarizeOciFailure } from './kyc-candidate-oci-failure-summary.mjs';

const helperPath = fileURLToPath(new URL('./kyc-candidate-oci-archive.py', import.meta.url));
const failureSummaryPath = fileURLToPath(new URL('./kyc-candidate-oci-failure-summary.mjs', import.meta.url));
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function writeBlob(layout, value) {
  const digest = sha256(value);
  const path = join(layout, 'blobs', 'sha256', digest);
  mkdirSync(join(layout, 'blobs', 'sha256'), { recursive: true });
  writeFileSync(path, value);
  return { digest: `sha256:${digest}`, size: value.length };
}

function writeJsonBlob(layout, object) {
  const bytes = Buffer.from(JSON.stringify(object));
  return { ...writeBlob(layout, bytes), bytes };
}

function makeArchive(archivePath, layoutPath) {
  const source = [
    'import os, sys, tarfile',
    'with tarfile.open(sys.argv[1], "w") as archive:',
    '    for name in ("oci-layout", "index.json", "blobs"):',
    '        archive.add(os.path.join(sys.argv[2], name), arcname=name)',
  ].join('\n');
  const attempts = process.platform === 'win32'
    ? [['py', ['-3', '-c', source, archivePath, layoutPath]], ['python', ['-c', source, archivePath, layoutPath]]]
    : [['python3', ['-c', source, archivePath, layoutPath]]];
  for (const [command, args] of attempts) {
    const result = spawnSync(command, args, { encoding: 'utf8' });
    if (result.error?.code === 'ENOENT') continue;
    assert.equal(result.status, 0, 'Python should create the synthetic OCI tar fixture');
    return;
  }
  throw new Error('Python 3 is required to create the OCI archive test fixture');
}

function createArchive(root, {
  corruptLayer = false,
  omitConfigMetadata = false,
  wrongConfigMetadata = false,
  omitImagePlatform = false,
  wrongImagePlatform = false,
  ociArtifactAttestation = false,
  omitAttestationAnnotations = false,
  wrongArtifactType = false,
  wrongAttestationSubject = false,
  nestedBuildxIndex = false,
  nestedIndexDepth = 1,
  malformedImageManifest = false,
  configOs = 'linux',
  configArchitecture = 'amd64',
} = {}) {
  const layout = join(root, 'oci-layout-dir');
  mkdirSync(layout, { recursive: true });
  writeFileSync(join(layout, 'oci-layout'), JSON.stringify({ imageLayoutVersion: '1.0.0' }));

  const config = writeJsonBlob(layout, { architecture: configArchitecture, os: configOs, config: {} });
  const layerBytes = Buffer.from('synthetic-image-layer');
  const layer = writeBlob(layout, layerBytes);
  const manifest = writeJsonBlob(layout, malformedImageManifest ? {
    schemaVersion: 2,
    mediaType: 'application/vnd.oci.image.manifest.v1+json',
    config: 'wrong-type',
    layers: [],
  } : {
    schemaVersion: 2,
    mediaType: 'application/vnd.oci.image.manifest.v1+json',
    config: {
      mediaType: 'application/vnd.oci.image.config.v1+json',
      digest: config.digest,
      size: config.size,
    },
    layers: [{ mediaType: 'application/vnd.oci.image.layer.v1.tar', ...layer }],
  });

  const attestationConfig = writeBlob(layout, Buffer.from('{}'));
  const attestationLayer = writeBlob(layout, Buffer.from('synthetic-provenance-attestation'));
  const attestation = writeJsonBlob(layout, {
    schemaVersion: 2,
    mediaType: 'application/vnd.oci.image.manifest.v1+json',
    ...(ociArtifactAttestation ? {
      artifactType: wrongArtifactType
        ? 'application/example.unrelated-artifact.v1'
        : 'application/vnd.docker.attestation.manifest.v1+json',
      subject: { digest: wrongAttestationSubject ? `sha256:${'1'.repeat(64)}` : manifest.digest },
    } : {}),
    config: { mediaType: 'application/vnd.unknown.config.v1+json', ...attestationConfig },
    layers: [{ mediaType: 'application/vnd.in-toto+json', ...attestationLayer }],
  });

  const childDescriptors = [
    {
      mediaType: 'application/vnd.oci.image.manifest.v1+json',
      digest: manifest.digest,
      size: manifest.size,
      ...(!omitImagePlatform ? {
        platform: { architecture: wrongImagePlatform ? 'arm64' : 'amd64', os: 'linux' },
      } : {}),
    },
    {
      mediaType: 'application/vnd.oci.image.manifest.v1+json',
      digest: attestation.digest,
      size: attestation.size,
      platform: { architecture: 'unknown', os: 'unknown' },
      ...(!omitAttestationAnnotations ? { annotations: {
        'vnd.docker.reference.type': 'attestation-manifest',
        'vnd.docker.reference.digest': manifest.digest,
      } } : {}),
    },
  ];
  let buildxIndex = nestedBuildxIndex ? writeJsonBlob(layout, {
    schemaVersion: 2,
    mediaType: 'application/vnd.oci.image.index.v1+json',
    manifests: childDescriptors,
  }) : null;
  for (let level = 1; nestedBuildxIndex && level < nestedIndexDepth; level += 1) {
    buildxIndex = writeJsonBlob(layout, {
      schemaVersion: 2,
      mediaType: 'application/vnd.oci.image.index.v1+json',
      manifests: [{
        mediaType: 'application/vnd.oci.image.index.v1+json',
        digest: buildxIndex.digest,
        size: buildxIndex.size,
      }],
    });
  }
  const index = {
    schemaVersion: 2,
    mediaType: 'application/vnd.oci.image.index.v1+json',
    manifests: nestedBuildxIndex ? [{
      mediaType: 'application/vnd.oci.image.index.v1+json',
      digest: buildxIndex.digest,
      size: buildxIndex.size,
      annotations: { 'org.opencontainers.image.ref.name': 'synthetic' },
    }] : childDescriptors,
  };
  const indexBytes = Buffer.from(JSON.stringify(index));
  writeFileSync(join(layout, 'index.json'), indexBytes);
  const metadataPath = join(root, 'buildx-metadata.json');
  const metadata = {
    'containerimage.digest': nestedBuildxIndex ? buildxIndex.digest : `sha256:${sha256(indexBytes)}`,
    'containerimage.descriptor': {
      digest: nestedBuildxIndex ? buildxIndex.digest : `sha256:${sha256(indexBytes)}`,
      mediaType: 'application/vnd.oci.image.index.v1+json',
      size: nestedBuildxIndex ? buildxIndex.size : indexBytes.length,
    },
  };
  if (!omitConfigMetadata) {
    metadata['containerimage.config.digest'] = wrongConfigMetadata
      ? `sha256:${'0'.repeat(64)}`
      : config.digest;
  }
  writeFileSync(metadataPath, JSON.stringify(metadata));

  if (corruptLayer) {
    writeFileSync(join(layout, 'blobs', 'sha256', layer.digest.slice('sha256:'.length)), 'tampered-layer');
  }
  const archivePath = join(root, 'candidate.oci.tar');
  makeArchive(archivePath, layout);
  return {
    archivePath,
    metadataPath,
    indexDigest: nestedBuildxIndex ? buildxIndex.digest : `sha256:${sha256(indexBytes)}`,
    platformManifestDigest: manifest.digest,
    configDigest: config.digest,
  };
}

function runValidator(archivePath, metadataPath) {
  const candidates = process.platform === 'win32'
    ? [['py', ['-3', helperPath, archivePath, metadataPath]], ['python', [helperPath, archivePath, metadataPath]]]
    : [['python3', [helperPath, archivePath, metadataPath]]];
  for (const [command, args] of candidates) {
    const result = spawnSync(command, args, { encoding: 'utf8' });
    if (result.error?.code === 'ENOENT') continue;
    return result;
  }
  throw new Error('Python 3 is required for the OCI archive validator test');
}

test('OCI archive validator binds the tar, linux/amd64 image, config, and Buildx attestation', () => {
  const temp = mkdtempSync(join(tmpdir(), 'kyc-oci-archive-'));
  try {
    const fixture = createArchive(temp);
    const result = runValidator(fixture.archivePath, fixture.metadataPath);
    assert.equal(result.status, 0, result.stderr);
    const identity = JSON.parse(result.stdout);
    assert.equal(identity.indexDigest, fixture.indexDigest);
    assert.equal(identity.configDigest, fixture.configDigest);
    assert.equal(identity.platform, 'linux/amd64');
    assert.equal(identity.attestationManifestCount, 1);
    assert.equal(identity.archiveSha256, sha256(readFileSync(fixture.archivePath)));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('OCI archive validator rejects blob tampering without echoing file content or paths', () => {
  const temp = mkdtempSync(join(tmpdir(), 'kyc-oci-archive-corrupt-'));
  try {
    const fixture = createArchive(temp, { corruptLayer: true });
    const result = runValidator(fixture.archivePath, fixture.metadataPath);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /^OCI archive validation failed; classification=descriptor_blob_integrity_mismatch\.\r?\n$/);
    assert.doesNotMatch(result.stderr, /candidate\.oci\.tar|synthetic|tampered-layer|C:\\/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('OCI archive validator accepts Buildx OCI metadata that omits the optional config digest', () => {
  const temp = mkdtempSync(join(tmpdir(), 'kyc-oci-archive-no-config-metadata-'));
  try {
    const fixture = createArchive(temp, { omitConfigMetadata: true });
    const result = runValidator(fixture.archivePath, fixture.metadataPath);
    assert.equal(result.status, 0, result.stderr);
    const identity = JSON.parse(result.stdout);
    assert.equal(identity.buildxConfigDigest, null);
    assert.equal(identity.configDigest, fixture.configDigest);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('OCI archive validator derives the target platform from the image config when the index hint is absent', () => {
  const temp = mkdtempSync(join(tmpdir(), 'kyc-oci-archive-no-platform-hint-'));
  try {
    const fixture = createArchive(temp, { omitImagePlatform: true });
    const result = runValidator(fixture.archivePath, fixture.metadataPath);
    assert.equal(result.status, 0, result.stderr);
    const identity = JSON.parse(result.stdout);
    assert.equal(identity.platform, 'linux/amd64');
    assert.equal(identity.configDigest, fixture.configDigest);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('OCI archive validator rejects an index platform hint that conflicts with its verified image config', () => {
  const temp = mkdtempSync(join(tmpdir(), 'kyc-oci-archive-platform-hint-mismatch-'));
  try {
    const fixture = createArchive(temp, { wrongImagePlatform: true });
    const result = runValidator(fixture.archivePath, fixture.metadataPath);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /^OCI archive validation failed; classification=descriptor_config_platform_mismatch\.\r?\n$/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('OCI archive validator supports modern OCI artifact attestations bound to the image manifest', () => {
  const temp = mkdtempSync(join(tmpdir(), 'kyc-oci-archive-artifact-attestation-'));
  try {
    const fixture = createArchive(temp, {
      omitImagePlatform: true,
      ociArtifactAttestation: true,
      omitAttestationAnnotations: true,
    });
    const result = runValidator(fixture.archivePath, fixture.metadataPath);
    assert.equal(result.status, 0, result.stderr);
    const identity = JSON.parse(result.stdout);
    assert.equal(identity.attestationManifestCount, 1);
    assert.equal(identity.platformManifestDigest, fixture.platformManifestDigest);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('OCI archive validator follows the Buildx image-index descriptor inside the layout index', () => {
  const temp = mkdtempSync(join(tmpdir(), 'kyc-oci-archive-nested-index-'));
  try {
    const fixture = createArchive(temp, { nestedBuildxIndex: true, omitImagePlatform: true });
    const result = runValidator(fixture.archivePath, fixture.metadataPath);
    assert.equal(result.status, 0, result.stderr);
    const identity = JSON.parse(result.stdout);
    assert.equal(identity.indexDigest, fixture.indexDigest);
    assert.equal(identity.buildxContainerImageDigest, fixture.indexDigest);
    assert.equal(identity.platformManifestDigest, fixture.platformManifestDigest);
    assert.equal(identity.configDigest, fixture.configDigest);
    assert.equal(identity.attestationManifestCount, 1);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('OCI archive validator rejects excessive nested index depth', () => {
  const temp = mkdtempSync(join(tmpdir(), 'kyc-oci-archive-index-depth-'));
  try {
    const fixture = createArchive(temp, { nestedBuildxIndex: true, nestedIndexDepth: 7 });
    const result = runValidator(fixture.archivePath, fixture.metadataPath);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /^OCI archive validation failed; classification=oci_index_depth_exceeded\.\r?\n$/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('OCI archive validator rejects unrelated OCI artifacts instead of treating them as images or provenance', () => {
  const temp = mkdtempSync(join(tmpdir(), 'kyc-oci-archive-unrelated-artifact-'));
  try {
    const fixture = createArchive(temp, { ociArtifactAttestation: true, wrongArtifactType: true });
    const result = runValidator(fixture.archivePath, fixture.metadataPath);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /^OCI archive validation failed; classification=oci_artifact_type_unexpected\.\r?\n$/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('OCI archive validator rejects an OCI artifact attestation with a different subject', () => {
  const temp = mkdtempSync(join(tmpdir(), 'kyc-oci-archive-artifact-subject-mismatch-'));
  try {
    const fixture = createArchive(temp, { ociArtifactAttestation: true, wrongAttestationSubject: true });
    const result = runValidator(fixture.archivePath, fixture.metadataPath);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /^OCI archive validation failed; classification=buildx_attestation_subject_mismatch\.\r?\n$/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('OCI archive validator rejects a config that is not linux/amd64', () => {
  const temp = mkdtempSync(join(tmpdir(), 'kyc-oci-archive-wrong-config-platform-'));
  try {
    const fixture = createArchive(temp, { omitImagePlatform: true, configArchitecture: 'arm64' });
    const result = runValidator(fixture.archivePath, fixture.metadataPath);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /^OCI archive validation failed; classification=oci_image_config_platform_unexpected\.\r?\n$/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('OCI archive validator rejects a present Buildx config digest that differs from the verified archive config', () => {
  const temp = mkdtempSync(join(tmpdir(), 'kyc-oci-archive-wrong-config-metadata-'));
  try {
    const fixture = createArchive(temp, { wrongConfigMetadata: true });
    const result = runValidator(fixture.archivePath, fixture.metadataPath);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /^OCI archive validation failed; classification=buildx_metadata_config_digest_mismatch\.\r?\n$/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('OCI archive failure diagnostics expose only allowlisted malformed-manifest shape categories', () => {
  const temp = mkdtempSync(join(tmpdir(), 'kyc-oci-archive-shape-'));
  try {
    const fixture = createArchive(temp, { malformedImageManifest: true });
    const result = runValidator(fixture.archivePath, fixture.metadataPath);
    assert.notEqual(result.status, 0);
    assert.equal(result.stderr.split(/\r?\n/)[0],
      'OCI archive validation failed; classification=platform_manifest_malformed.');
    const summary = summarizeOciFailure({ image: 'api', logText: result.stderr });
    assert.deepEqual(summary, {
      schemaVersion: 1,
      image: 'api',
      status: 'failed',
      classification: 'platform_manifest_malformed',
      safeShape: {
        descriptorMedia: 'oci_manifest',
        manifestMedia: 'oci_manifest',
        descriptorArtifact: 'none',
        manifestArtifact: 'none',
        annotation: 'none',
        shape: 'fields_wrong_type',
        subject: 'absent',
      },
    });
    assert.doesNotMatch(JSON.stringify(summary), /candidate\.oci\.tar|C:\\|synthetic-image-layer/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('OCI failure summarizer rejects arbitrary descriptor values and never copies private log text', () => {
  const privateMarker = 'SYNTHETIC_PRIVATE_DESCRIPTOR_AND_PATH';
  const summary = summarizeOciFailure({
    image: 'redis',
    logText: [
      'OCI archive validation failed; classification=platform_manifest_malformed.',
      `OCI archive validation details; descriptor_media=${privateMarker};manifest_media=oci_index;descriptor_artifact=none;manifest_artifact=none;annotation=none;shape=nested_index;subject=absent.`,
      `private diagnostic ${privateMarker} D:\\private\\runner.log`,
    ].join('\n'),
  });
  assert.deepEqual(summary, {
    schemaVersion: 1,
    image: 'redis',
    status: 'failed',
    classification: 'platform_manifest_malformed',
  });
  assert.doesNotMatch(JSON.stringify(summary), /SYNTHETIC_PRIVATE|private\\runner|D:/);
});

test('OCI failure summary CLI writes redacted shape evidence without stdout or stderr', () => {
  const temp = mkdtempSync(join(tmpdir(), 'kyc-oci-failure-summary-'));
  try {
    const logPath = join(temp, 'private-validation.log');
    const outputPath = join(temp, 'public-summary.json');
    writeFileSync(logPath, [
      'OCI archive validation failed; classification=platform_manifest_malformed.',
      'OCI archive validation details; descriptor_media=oci_manifest;manifest_media=oci_index;descriptor_artifact=none;manifest_artifact=none;annotation=none;shape=nested_index;subject=absent.',
      'SYNTHETIC_PRIVATE_DATA /private/runner/archive.tar',
    ].join('\n'), { mode: 0o600 });
    const result = spawnSync(process.execPath, [
      failureSummaryPath,
      '--image', 'frontend',
      '--log-file', logPath,
      '--output', outputPath,
    ], { encoding: 'utf8' });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
    const output = readFileSync(outputPath, 'utf8');
    assert.match(output, /"classification": "platform_manifest_malformed"/);
    assert.match(output, /"shape": "nested_index"/);
    assert.doesNotMatch(output, /SYNTHETIC_PRIVATE_DATA|private\/runner|archive\.tar/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
