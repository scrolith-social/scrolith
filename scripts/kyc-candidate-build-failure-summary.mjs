import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const images = new Set([
  'api',
  'migrator',
  'frontend',
  'clamav',
  'clamav-tls-bridge',
  'redis',
  'buildx-canary',
]);
const commandCategories = new Set(['buildx-build', 'container-smoke', 'oci-scan-input']);

const classifications = [
  ['disk-space-exhausted', /no space left on device|disk quota exceeded|not enough space/i],
  ['docker-daemon-unavailable', /cannot connect to the docker daemon|error during connect|is the docker daemon running/i],
  ['buildkit-worker-unavailable', /deadlineexceeded|failed to dial.*grpc|no worker found|worker.{0,40}unavailable/i],
  ['base-image-pull-failed', /failed to resolve source metadata|pull access denied|manifest unknown|no matching manifest/i],
  ['network-fetch-failed', /network is unreachable|connection reset|temporary failure in name resolution|i\/o timeout|unexpected eof/i],
  ['download-not-found', /wget: server returned error: HTTP\/\d(?:\.\d)? 404 Not Found/i],
  ['apk-package-resolution-failed', /unsatisfiable constraints|unable to select packages|apk add.{0,80}(failed|error)/i],
  ['npm-install-failed', /npm error|npm err!|npm ci.{0,80}(failed|error)/i],
  ['go-build-or-test-failed', /go test.{0,80}failed|go build.{0,80}failed|undefined:|cannot find package/i],
  ['build-context-copy-failed', /failed to calculate checksum|copy failed|no such file or directory/i],
  ['image-export-failed', /failed to export|error writing image|failed to load image|exporting to image.{0,80}error/i],
  ['redis-runtime-smoke-failed', /redis-server.*(error|fatal)|connection refused|redis ping failed|health status.*(unhealthy|starting)|container smoke check failed/i],
  ['build-step-failed', /executor failed running|failed to solve|process ".{0,120}" did not complete successfully/i],
];

export function summarizeBuildFailure({ image, commandCategory, exitCode, logText }) {
  if (!images.has(image)) throw new TypeError('unsupported image identifier');
  if (!commandCategories.has(commandCategory)) throw new TypeError('unsupported build command category');
  if (!Number.isInteger(exitCode) || exitCode < 1 || exitCode > 255) {
    throw new TypeError('invalid build exit code');
  }
  if (typeof logText !== 'string') throw new TypeError('build log must be text');

  const classification = image === 'clamav' && commandCategory === 'container-smoke'
    ? 'clamav-runtime-smoke-failed'
    : logText.length === 0
      ? 'empty-build-log'
      : classifications.find(([, pattern]) => pattern.test(logText))?.[0] ?? 'unclassified-build-failure';

  return {
    schemaVersion: 1,
    image,
    commandCategory,
    exitCode,
    classification,
  };
}

function main() {
  const { values } = parseArgs({
    options: {
      image: { type: 'string' },
      'command-category': { type: 'string' },
      'exit-code': { type: 'string' },
      'log-file': { type: 'string' },
      output: { type: 'string' },
    },
    strict: true,
  });
  const exitCode = Number(values['exit-code']);
  const summary = summarizeBuildFailure({
    image: values.image,
    commandCategory: values['command-category'],
    exitCode,
    logText: readFileSync(values['log-file'], 'utf8'),
  });
  writeFileSync(values.output, `${JSON.stringify(summary, null, 2)}\n`, { mode: 0o600 });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch {
    process.stderr.write('build failure summary could not be generated\n');
    process.exitCode = 1;
  }
}
