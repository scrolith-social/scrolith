import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';

import { validateOciLayout } from './kyc-candidate-oci-layout.mjs';

const sha = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

function makeLayout({
  reference = 'api-run-1',
  duplicateReference = false,
  corruptManifestBlob = false,
  corruptLayerBlob = false,
  wrongLayoutVersion = false,
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'kyc-oci-layout-'));
  const blobs = join(root, 'blobs', 'sha256');
  mkdirSync(blobs, { recursive: true });
  const configBytes = Buffer.from('{"architecture":"amd64","os":"linux"}');
  const layerBytes = Buffer.from('synthetic OCI layer');
  const configDigest = sha(configBytes);
  const layerDigest = sha(layerBytes);
  writeFileSync(join(blobs, configDigest.slice('sha256:'.length)), configBytes);
  writeFileSync(join(blobs, layerDigest.slice('sha256:'.length)), corruptLayerBlob ? Buffer.from('altered layer') : layerBytes);
  const manifest = Buffer.from(JSON.stringify({
    schemaVersion: 2,
    mediaType: 'application/vnd.oci.image.manifest.v1+json',
    config: { mediaType: 'application/vnd.oci.image.config.v1+json', digest: configDigest, size: configBytes.length },
    layers: [{ mediaType: 'application/vnd.oci.image.layer.v1.tar', digest: layerDigest, size: layerBytes.length }],
  }));
  const manifestDigest = sha(manifest);
  writeFileSync(join(blobs, manifestDigest.slice('sha256:'.length)), corruptManifestBlob ? Buffer.from('corrupt') : manifest);
  const descriptor = {
    mediaType: 'application/vnd.oci.image.manifest.v1+json',
    digest: manifestDigest,
    size: manifest.length,
    annotations: { 'org.opencontainers.image.ref.name': reference },
  };
  const index = {
    schemaVersion: 2,
    manifests: duplicateReference ? [descriptor, descriptor] : [descriptor],
  };
  writeFileSync(join(root, 'index.json'), JSON.stringify(index));
  writeFileSync(join(root, 'oci-layout'), JSON.stringify({ imageLayoutVersion: wrongLayoutVersion ? '0.9.0' : '1.0.0' }));
  return { root, reference, manifestDigest };
}

test('OCI layout validation binds the named manifest to the archive platform digest', async () => {
  const fixture = makeLayout();
  try {
    const identity = await validateOciLayout(
      fixture.root,
      fixture.reference,
      fixture.manifestDigest,
      'a'.repeat(64),
    );
    assert.equal(identity.inputType, 'oci-layout-directory');
    assert.equal(identity.reference, fixture.reference);
    assert.equal(identity.platformManifestDigest, fixture.manifestDigest);
    assert.equal(identity.scanInputManifestDigest, fixture.manifestDigest);
    assert.equal(identity.archiveSha256, 'a'.repeat(64));
    assert.match(identity.ociLayoutIndexSha256, /^[a-f0-9]{64}$/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('OCI layout validation rejects a manifest different from the validated archive digest', async () => {
  const fixture = makeLayout();
  try {
    await assert.rejects(
      validateOciLayout(fixture.root, fixture.reference, `sha256:${'0'.repeat(64)}`, 'a'.repeat(64)),
      /OCI layout identity is invalid/,
    );
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('OCI layout validation rejects ambiguous reference annotations', async () => {
  const fixture = makeLayout({ duplicateReference: true });
  try {
    await assert.rejects(
      validateOciLayout(fixture.root, fixture.reference, fixture.manifestDigest, 'a'.repeat(64)),
      /OCI layout identity is invalid/,
    );
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('OCI layout validation rejects a manifest blob whose bytes do not match its digest and size', async () => {
  const fixture = makeLayout({ corruptManifestBlob: true });
  try {
    await assert.rejects(
      validateOciLayout(fixture.root, fixture.reference, fixture.manifestDigest, 'a'.repeat(64)),
      /OCI layout identity is invalid/,
    );
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('OCI layout validation rejects a referenced image layer whose bytes do not match its descriptor', async () => {
  const fixture = makeLayout({ corruptLayerBlob: true });
  try {
    await assert.rejects(
      validateOciLayout(fixture.root, fixture.reference, fixture.manifestDigest, 'a'.repeat(64)),
      /OCI layout identity is invalid/,
    );
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('OCI layout validation rejects an unsupported layout marker', async () => {
  const fixture = makeLayout({ wrongLayoutVersion: true });
  try {
    await assert.rejects(
      validateOciLayout(fixture.root, fixture.reference, fixture.manifestDigest, 'a'.repeat(64)),
      /OCI layout identity is invalid/,
    );
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});
