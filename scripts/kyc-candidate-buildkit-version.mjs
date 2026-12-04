import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function parseBuildkitVersion(inspectOutput) {
  if (typeof inspectOutput !== 'string') return null;
  const match = inspectOutput.match(/^BuildKit version:\s*(v[0-9][A-Za-z0-9.+_-]*)\s*$/m);
  return match?.[1] ?? null;
}

function main() {
  const [inputPath, outputPath, ...extra] = process.argv.slice(2);
  if (!inputPath || !outputPath || extra.length > 0) {
    process.stderr.write('BuildKit version evidence arguments are invalid\n');
    process.exitCode = 2;
    return;
  }

  let version = null;
  try {
    version = parseBuildkitVersion(readFileSync(inputPath, 'utf8'));
  } catch {
    // Keep runner diagnostics private and emit only an allowlisted status.
  }
  writeFileSync(outputPath, `buildkit_version=${version ?? 'unavailable'}\n`, { mode: 0o600 });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
