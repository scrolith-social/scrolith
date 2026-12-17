import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { summarizeBuildFailure } from './kyc-candidate-build-failure-summary.mjs';

const comparisonDefinitions = Object.freeze({
  load_provenance_max: '--load --provenance=mode=max',
  load_provenance_false: '--load --provenance=false (diagnostic only; output discarded)',
  oci_provenance_max: '--output type=oci (ephemeral archive) --provenance=mode=max',
});

const errorExcerpts = Object.freeze({
  'disk-space-exhausted': 'Safe excerpt: runner storage exhausted during the build.',
  'docker-daemon-unavailable': 'Safe excerpt: Docker daemon was unavailable during the build.',
  'buildkit-worker-unavailable': 'Safe excerpt: BuildKit worker was unavailable or unresponsive.',
  'base-image-pull-failed': 'Safe excerpt: pinned base image resolution or pull failed.',
  'network-fetch-failed': 'Safe excerpt: a build network fetch or connection failed.',
  'apk-package-resolution-failed': 'Safe excerpt: APK package resolution or installation failed.',
  'npm-install-failed': 'Safe excerpt: npm dependency installation failed.',
  'go-build-or-test-failed': 'Safe excerpt: a Go compilation or test step failed.',
  'build-context-copy-failed': 'Safe excerpt: a build-context copy or checksum operation failed.',
  'image-export-failed': 'Safe excerpt: image export or local load failed.',
  'redis-runtime-smoke-failed': 'Safe excerpt: the Redis runtime smoke check failed.',
  'build-step-failed': 'Safe excerpt: a Dockerfile build step failed.',
  'unclassified-build-failure': 'Safe excerpt: no allowlisted failure signature matched.',
  'build-timeout': 'Safe excerpt: the canary exceeded its 90-second command timeout.',
});

function readText(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

function versionMatch(text, pattern) {
  return text.match(pattern)?.[1] ?? 'unavailable';
}

export function parseDockerVersions(text) {
  return {
    client: versionMatch(text, /^client=([0-9][A-Za-z0-9.+_-]*)\s+server=/m),
    server: versionMatch(text, /\bserver=([0-9][A-Za-z0-9.+_-]*)\s*$/m),
  };
}

export function parseBuildxVersion(text) {
  return versionMatch(text, /\b(v[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?)(?:\s|$)/);
}

export function parseBuilderInspect(text) {
  return {
    driver: versionMatch(text, /^Driver:\s*([A-Za-z0-9_-]+)\s*$/m),
    buildkit: versionMatch(text, /^BuildKit version:\s*(v[0-9][A-Za-z0-9.+_-]*)\s*$/m),
  };
}

export function parseImageStore(text) {
  if (typeof text !== 'string') return 'unavailable';
  const separator = text.indexOf('|');
  if (separator < 0) return 'unavailable';

  const storageDriver = text.slice(0, separator).trim();
  let driverStatus;
  try {
    driverStatus = JSON.parse(text.slice(separator + 1));
  } catch {
    return 'unavailable';
  }

  if (!Array.isArray(driverStatus)) return 'unavailable';
  const driverType = driverStatus.find((entry) => Array.isArray(entry) && entry[0] === 'driver-type')?.[1];
  if (typeof driverType === 'string' && driverType.includes('containerd')) return 'containerd';
  if (/^(overlay2?|aufs|btrfs|zfs|vfs|devicemapper)$/i.test(storageDriver)) return 'classic';
  return 'unavailable';
}

export function buildRunnerDiagnostics({
  dockerVersion, buildxVersion, builderInspect, imageStore,
  dockerVersionExitCode, buildxVersionExitCode, imageStoreExitCode, inspectExitCode,
}) {
  const docker = parseDockerVersions(dockerVersion);
  const builder = parseBuilderInspect(builderInspect);
  return {
    schemaVersion: 1,
    dockerClientVersion: docker.client,
    dockerServerVersion: docker.server,
    buildxVersion: parseBuildxVersion(buildxVersion),
    builderDriver: builder.driver,
    buildkitVersion: builder.buildkit,
    imageStoreType: parseImageStore(imageStore),
    dockerVersionExitCode,
    buildxVersionExitCode,
    imageStoreExitCode,
    builderInspectExitCode: Number.isInteger(inspectExitCode) ? inspectExitCode : null,
  };
}

export function buildComparisonResult({ comparison, exitCode, elapsedSeconds, logText }) {
  if (!Object.hasOwn(comparisonDefinitions, comparison)) throw new TypeError('unsupported comparison');
  if (!Number.isInteger(exitCode) || exitCode < 0 || exitCode > 255) throw new TypeError('invalid exit code');
  if (!Number.isInteger(elapsedSeconds) || elapsedSeconds < 0) throw new TypeError('invalid elapsed time');

  const failed = exitCode !== 0;
  const base = failed
    ? summarizeBuildFailure({
      image: 'buildx-canary',
      commandCategory: 'buildx-build',
      exitCode: exitCode || 1,
      logText,
    })
    : { classification: 'none' };
  const classification = failed && (exitCode === 124 || exitCode === 137)
    ? 'build-timeout'
    : base.classification;

  return {
    schemaVersion: 1,
    comparison,
    flags: comparisonDefinitions[comparison],
    result: failed ? 'failed' : 'passed',
    exitCode,
    elapsedSeconds,
    classification,
    safeErrorExcerpt: failed ? errorExcerpts[classification] ?? errorExcerpts['unclassified-build-failure'] : null,
  };
}

export function interpretComparisons(results) {
  const byName = new Map(results.map((result) => [result.comparison, result.result]));
  const max = byName.get('load_provenance_max');
  const noProvenance = byName.get('load_provenance_false');
  const oci = byName.get('oci_provenance_max');
  if (!max || !noProvenance || !oci) return 'incomplete-comparison';
  if (max === 'passed' && noProvenance === 'passed' && oci === 'passed') return 'prior-failure-not-reproduced';
  if (max === 'failed' && noProvenance === 'passed' && oci === 'passed') return 'load-and-max-provenance-interaction';
  if (max === 'failed' && noProvenance === 'failed' && oci === 'passed') return 'docker-load-exporter-path';
  if (max === 'passed' && noProvenance === 'passed' && oci === 'failed') return 'oci-exporter-path';
  if (max === 'failed' && noProvenance === 'failed' && oci === 'failed') return 'common-build-path-or-runner';
  return 'mixed-results-require-review';
}

function main() {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === 'runner' && args.length === 9) {
    const [dockerVersionPath, buildxVersionPath, inspectPath, imageStorePath,
      dockerVersionStatus, buildxVersionStatus, imageStoreStatus, inspectStatus, outputPath] = args;
    const diagnostics = buildRunnerDiagnostics({
      dockerVersion: readText(dockerVersionPath),
      buildxVersion: readText(buildxVersionPath),
      builderInspect: readText(inspectPath),
      imageStore: readText(imageStorePath),
      dockerVersionExitCode: Number(dockerVersionStatus),
      buildxVersionExitCode: Number(buildxVersionStatus),
      imageStoreExitCode: Number(imageStoreStatus),
      inspectExitCode: Number(inspectStatus),
    });
    writeFileSync(outputPath, `${JSON.stringify(diagnostics, null, 2)}\n`, { mode: 0o600 });
    return;
  }
  if (mode === 'comparison' && args.length === 5) {
    const [comparison, exitCode, elapsedSeconds, logPath, outputPath] = args;
    const result = buildComparisonResult({
      comparison,
      exitCode: Number(exitCode),
      elapsedSeconds: Number(elapsedSeconds),
      logText: readText(logPath),
    });
    writeFileSync(outputPath, `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600 });
    return;
  }
  if (mode === 'matrix' && args.length === 4) {
    const [maxPath, noProvenancePath, ociPath, outputPath] = args;
    const results = [maxPath, noProvenancePath, ociPath].map((path) => JSON.parse(readText(path)));
    const matrix = {
      schemaVersion: 1,
      comparisons: results.map(({ comparison, result, exitCode, classification }) => ({
        comparison, result, exitCode, classification,
      })),
      interpretation: interpretComparisons(results),
      interpretationLimit: 'The canary compares Buildx output options only; it does not identify an unrelated image-specific failure.',
    };
    writeFileSync(outputPath, `${JSON.stringify(matrix, null, 2)}\n`, { mode: 0o600 });
    return;
  }
  process.stderr.write('Buildx diagnostic arguments are invalid\n');
  process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
