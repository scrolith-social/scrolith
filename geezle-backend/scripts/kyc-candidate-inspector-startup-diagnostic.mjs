import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const classifications = [
  ['tls_certificate_load', /could not load server certificate|certificate file.*(?:permission denied|not found|failed)/i],
  ['tls_private_key_permissions', /private key file.*(?:must be owned|permission denied|group or world access)/i],
  ['tls_private_key_load', /could not load private key|private key.*(?:invalid|failed to load)/i],
  ['tls_configuration', /SSL error|SSL configuration|ssl_cert_file|ssl_key_file/i],
  ['listener_bind', /could not bind|address already in use|could not create TCP\/IP sockets|could not create.*socket/i],
  ['startup_recovery', /database system is starting up|database system is in recovery|redo starts at|redo done/i],
  ['postgres_ready', /database system is ready to accept connections/i],
  ['postgres_fatal', /\bFATAL\b/i],
  ['postgres_panic', /\bPANIC\b/i]
];

export function summarizeStartupLog(logText) {
  const categories = new Set();
  let diagnosticLines = 0;

  for (const line of String(logText).split(/\r?\n/)) {
    if (!/\b(?:FATAL|PANIC|ERROR|WARNING|LOG)\b/i.test(line)) continue;
    diagnosticLines += 1;
    const match = classifications.find(([, pattern]) => pattern.test(line));
    categories.add(match?.[0] ?? 'postgres_other_diagnostic');
  }

  return {
    source: 'postgres-container-startup',
    diagnosticLineCount: diagnosticLines,
    categories: [...categories].sort()
  };
}

async function main() {
  const path = process.argv[2];
  if (!path) {
    process.stderr.write('A private PostgreSQL startup-log path is required.\n');
    process.exitCode = 2;
    return;
  }

  try {
    const summary = summarizeStartupLog(await readFile(path, 'utf8'));
    process.stdout.write(`${JSON.stringify(summary)}\n`);
  } catch {
    process.stderr.write('Unable to read the private PostgreSQL startup log.\n');
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
