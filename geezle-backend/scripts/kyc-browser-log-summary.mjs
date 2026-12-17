import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

export function classifyStartup(log) {
  const categories = [
    ['missing-module', /ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|Cannot find (?:module|package)|Failed to resolve import|Could not resolve/i],
    ['vite-config', /failed to load config from|error when starting (?:the )?dev server|invalid vite config/i],
    ['private-browser-env-refused', /Refusing to (?:build|start) with credential-like environment variables/i],
    ['missing-configuration', /missing (required )?(environment|config|variable)|required environment variable|environment variable .{0,80} (missing|required)/i],
    ['database-connection', /P1001|P1000|P1017|database.*(unavailable|connection|refused|authentication|failed)|ECONNREFUSED.{0,80}5432/i],
    ['redis-connection', /redis.{0,100}(connection|unavailable|refused|failed)|ECONNREFUSED.{0,80}6379/i],
    ['storage-configuration', /AZURE_STORAGE.{0,100}(invalid|missing|required|unavailable)|blob.{0,80}(invalid|configuration|unavailable)/i],
    ['port-conflict', /EADDRINUSE/i],
    ['permission-denied', /EACCES|EPERM/i],
    ['process-out-of-memory', /heap out of memory|allocation failed|JavaScript heap out of memory/i],
    ['vite-runtime', /(?:vite|dev server).{0,100}(?:error|failed)|(?:error|failed).{0,100}(?:vite|dev server)/i]
  ];
  if (typeof log !== 'string') return 'unclassified';
  if (log.trim() === '') return 'empty-log';
  return categories.find(([, re]) => re.test(log))?.[0] ?? 'unclassified';
}

const acceptanceChecks = new Set([
  'clean_upload_accepted', 'response_private', 'document_row_persisted',
  'private_blob_persisted', 'session_and_document_restored_after_reload',
  'duplicate_retry_replayed', 'duplicate_not_retained_twice',
  'second_account_cannot_see_first_document', 'eicar_rejected',
  'infected_not_retained', 'scanner_outage_rejected', 'outage_not_retained',
  'scanner_recovered', 'upload_after_recovery', 'unauthenticated_access_denied'
]);

export function isKnownAcceptanceCheck(name) {
  return typeof name === 'string' && acceptanceChecks.has(name);
}

export function classifyAcceptanceFailure(error) {
  if (error?.message === 'Refusing a non-disposable KYC acceptance environment') return 'refused_environment';
  if (error?.name === 'AssertionError' && acceptanceChecks.has(error.message)) {
    return 'check_failed:' + error.message;
  }
  if (error?.name === 'TimeoutError') return 'browser_timeout';
  const codes = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EACCES', 'EPERM', 'ENOSPC', 'ENOMEM', 'EAI_AGAIN', 'ENOENT']);
  if (typeof error?.code === 'string' && codes.has(error.code)) return 'runtime_' + error.code;
  return 'unclassified';
}

async function main(args) {
  if (args.length !== 1) throw new Error('invalid arguments');
  let log = '';
  try { log = await readFile(resolve(args[0]), 'utf8'); } catch { /* no raw path is emitted */ }
  process.stdout.write('startup_failure_category=' + classifyStartup(log) + '\n');
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(() => { process.stderr.write('startup classification failed\n'); process.exitCode = 1; });
}
