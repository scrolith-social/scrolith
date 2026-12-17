import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const DIGEST = /^sha256:[a-f0-9]{64}$/;

function invalid() {
  throw new Error('OCI layout identity is invalid');
}

function sha256(bytes) {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

async function validateBlob(layoutDirectory, descriptor) {
  if (!descriptor || !DIGEST.test(descriptor.digest) ||
      !Number.isSafeInteger(descriptor.size) || descriptor.size < 0 ||
      typeof descriptor.mediaType !== 'string' || descriptor.mediaType.length === 0) invalid();

  const blobPath = resolve(layoutDirectory, 'blobs', 'sha256', descriptor.digest.slice('sha256:'.length));
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(blobPath)) {
    size += chunk.length;
    if (size > descriptor.size) invalid();
    hash.update(chunk);
  }
  if (size !== descriptor.size || `sha256:${hash.digest('hex')}` !== descriptor.digest) invalid();
}

export async function validateOciLayout(layoutDirectory, reference, expectedManifestDigest, archiveSha256) {
  if (typeof reference !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,127}$/.test(reference) ||
      !DIGEST.test(expectedManifestDigest) || !/^[a-f0-9]{64}$/.test(archiveSha256)) invalid();

  const layoutBytes = await readFile(resolve(layoutDirectory, 'oci-layout'));
  let layout;
  try {
    layout = JSON.parse(layoutBytes.toString('utf8'));
  } catch {
    invalid();
  }
  if (layout?.imageLayoutVersion !== '1.0.0') invalid();

  const indexBytes = await readFile(resolve(layoutDirectory, 'index.json'));
  let index;
  try {
    index = JSON.parse(indexBytes.toString('utf8'));
  } catch {
    invalid();
  }
  if (index?.schemaVersion !== 2 || !Array.isArray(index.manifests)) invalid();

  const matches = index.manifests.filter((descriptor) =>
    descriptor?.annotations?.['org.opencontainers.image.ref.name'] === reference);
  if (matches.length !== 1) invalid();

  const descriptor = matches[0];
  if (descriptor.digest !== expectedManifestDigest || !DIGEST.test(descriptor.digest) ||
      !Number.isSafeInteger(descriptor.size) || descriptor.size < 0 ||
      typeof descriptor.mediaType !== 'string') invalid();

  const manifestBytes = await readFile(resolve(
    layoutDirectory,
    'blobs',
    'sha256',
    descriptor.digest.slice('sha256:'.length),
  ));
  if (manifestBytes.length !== descriptor.size || sha256(manifestBytes) !== descriptor.digest) invalid();

  let manifest;
  try {
    manifest = JSON.parse(manifestBytes.toString('utf8'));
  } catch {
    invalid();
  }
  if (manifest?.schemaVersion !== 2 || manifest.mediaType !== descriptor.mediaType ||
      !manifest.config || !Array.isArray(manifest.layers)) invalid();
  await validateBlob(layoutDirectory, manifest.config);
  for (const layer of manifest.layers) await validateBlob(layoutDirectory, layer);

  return {
    schemaVersion: 1,
    inputType: 'oci-layout-directory',
    reference,
    archiveSha256,
    platformManifestDigest: expectedManifestDigest,
    scanInputManifestDigest: descriptor.digest,
    ociLayoutIndexSha256: createHash('sha256').update(indexBytes).digest('hex'),
  };
}

async function main(args) {
  if (args.length !== 4) invalid();
  const identity = await validateOciLayout(args[0], args[1], args[2], args[3]);
  process.stdout.write(`${JSON.stringify(identity)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(() => {
    process.stderr.write('OCI layout identity validation failed; details omitted.\n');
    process.exitCode = 1;
  });
}
