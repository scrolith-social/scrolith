import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const images = new Set(['api', 'migrator', 'frontend', 'clamav', 'clamav-tls-bridge', 'redis']);
const classificationPattern = /^[a-z][a-z0-9_]{0,63}$/;
const detailPattern = /^OCI archive validation details; descriptor_media=(oci_manifest|oci_index|docker_manifest|docker_index|other);manifest_media=(oci_manifest|oci_index|docker_manifest|docker_index|other);descriptor_artifact=(none|docker_attestation|other);manifest_artifact=(none|docker_attestation|other);annotation=(none|legacy_attestation|other);shape=(nested_index|config_and_layers_missing|config_missing|layers_missing|fields_wrong_type);subject=(present|absent)\.$/;

export function summarizeOciFailure({ image, logText }) {
  if (!images.has(image) || typeof logText !== 'string') {
    throw new TypeError('invalid OCI failure input');
  }

  const lines = logText.split(/\r?\n/);
  const rawClassification = lines
    .map((line) => line.match(/^OCI archive validation failed; classification=([a-z][a-z0-9_]{0,63})\.$/))
    .find(Boolean)?.[1];
  const classification = rawClassification && classificationPattern.test(rawClassification)
    ? rawClassification
    : 'unexpected_error';
  const detailMatch = lines
    .map((line) => line.match(detailPattern))
    .find(Boolean);

  const summary = {
    schemaVersion: 1,
    image,
    status: 'failed',
    classification,
  };

  if (detailMatch) {
    const [, descriptorMedia, manifestMedia, descriptorArtifact, manifestArtifact, annotation, shape, subject] = detailMatch;
    summary.safeShape = {
      descriptorMedia,
      manifestMedia,
      descriptorArtifact,
      manifestArtifact,
      annotation,
      shape,
      subject,
    };
  }

  return summary;
}

function main() {
  const { values } = parseArgs({
    options: {
      image: { type: 'string' },
      'log-file': { type: 'string' },
      output: { type: 'string' },
    },
    strict: true,
  });
  if (!values.image || !values['log-file'] || !values.output) throw new TypeError('required option missing');
  const summary = summarizeOciFailure({
    image: values.image,
    logText: readFileSync(values['log-file'], 'utf8'),
  });
  writeFileSync(values.output, `${JSON.stringify(summary, null, 2)}\n`, { mode: 0o600 });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch {
    process.stderr.write('OCI failure summary could not be generated\n');
    process.exitCode = 1;
  }
}
