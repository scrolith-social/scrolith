import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const smoke = await readFile(new URL('./windows-desktop-startup-smoke.mjs', import.meta.url), 'utf8');
const workflow = await readFile(new URL('../.github/workflows/scrolith-authorized-remote-validation.yml', import.meta.url), 'utf8');

test('desktop startup smoke is Windows-only and uses a loopback-served local frontend', () => {
  assert.match(smoke, /process\.platform !== 'win32'/);
  assert.match(smoke, /server\.listen\(0, '127\.0\.0\.1'/);
  assert.match(smoke, /SCROLITH_DESKTOP_URL: `http:\/\/scrolith\.com:\$\{port\}\//);
  assert.match(smoke, /MAP scrolith\.com 127\.0\.0\.1, MAP \* ~NOTFOUND/);
  assert.match(smoke, /SCROLITH_DISABLE_AUTO_UPDATE: '1'/);
  assert.match(smoke, /SCROLITH_DEBUG_DESKTOP: '0'/);
  assert.match(smoke, /request\.headers\.host/);
  assert.match(smoke, /localScripts/);
  assert.match(smoke, /localStyles/);
  assert.match(smoke, /rootChildren > 0/);
  assert.match(smoke, /scriptCount > 0/);
  assert.match(smoke, /assert\.equal\(result\.host, 'scrolith\.com'/);
  assert.match(smoke, /AbortSignal\.timeout\(1500\)/);
  assert.match(smoke, /timeoutMs = 30_000/);
  assert.doesNotMatch(smoke, /https:\/\/(?:www\.)?scrolith\.com|api\.scrolith\.com|downloads\.scrolith\.com/);
});

test('smoke cleanup terminates only its packaged process tree and retains profile if it remains alive', () => {
  assert.match(smoke, /taskkill\.exe', \['\/PID', String\(appProcess\.pid\), '\/T', '\/F'\]/);
  assert.match(smoke, /delay\(10_000\)/);
  assert.match(smoke, /if \(appStopped\) await rm\(profile, \{ recursive: true, force: true \}\)/);
  assert.match(smoke, /else console\.error\('desktop_smoke_profile_cleanup=deferred_to_ephemeral_runner/);
});

test('Windows package validation is unsigned, non-publishing, and runs only the loopback smoke', () => {
  const jobStart = workflow.indexOf('  windows-desktop-packaging:');
  const nextJob = workflow.indexOf('\n  backend-disposable-validation:', jobStart);
  const job = workflow.slice(jobStart, nextJob);
  assert.match(job, /CSC_IDENTITY_AUTO_DISCOVERY:\s*'false'/);
  assert.match(job, /--publish never/);
  assert.match(job, /Get-AuthenticodeSignature[\s\S]*NotSigned/);
  assert.match(job, /windows-desktop-startup-smoke\.mjs/);
  assert.match(job, /debug-backend|backend\.invalid/);
  assert.doesNotMatch(job, /\$\{\{\s*secrets\.|CSC_LINK|CSC_KEY_PASSWORD|publish-desktop-release|desktop:publish/);
});
