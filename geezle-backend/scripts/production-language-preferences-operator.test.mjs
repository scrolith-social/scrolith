import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const repositoryRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const parserPath = resolve(repositoryRoot, 'deploy/postgres/production-migrator-url-to-pgpass.awk');
const runnerPath = resolve(repositoryRoot, 'deploy/postgres/run-production-language-preferences-change.sh');
const adminRunnerPath = resolve(repositoryRoot, 'deploy/postgres/run-production-language-preferences-admin-session.sh');
const openSessionPath = resolve(repositoryRoot, 'deploy/postgres/scrolith-production-migrator-session-open.sql');
const closeSessionPath = resolve(repositoryRoot, 'deploy/postgres/scrolith-production-migrator-session-close.sql');

function parseConnectionUri(uri) {
  return spawnSync(process.env.AWK_BIN || 'awk', ['-f', parserPath], {
    input: uri,
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
    timeout: 5_000,
    windowsHide: true,
  });
}

test('URI parser pins target and escapes credentials for a temporary PGPASSFILE', () => {
  const result = parseConnectionUri(
    'postgresql://scrolith_migrator:p%3Ass%40word%5Ckey@psql-scrolith-prod-sea-2026.postgres.database.azure.com:5432/scrolith?sslmode=require',
  );

  assert.equal(result.status, 0);
  assert.equal(
    result.stdout,
    'psql-scrolith-prod-sea-2026.postgres.database.azure.com:5432:scrolith:scrolith_migrator:p\\:ss@word\\\\key\n',
  );
  assert.equal(result.stderr, '');
});

test('URI parser accepts postgres scheme with default port and preserves plus literally', () => {
  const result = parseConnectionUri(
    'postgres://scrolith_migrator:plus+sign@psql-scrolith-prod-sea-2026.postgres.database.azure.com/scrolith',
  );

  assert.equal(result.status, 0);
  assert.equal(
    result.stdout,
    'psql-scrolith-prod-sea-2026.postgres.database.azure.com:5432:scrolith:scrolith_migrator:plus+sign\n',
  );
});

test('URI parser rejects wrong host, port, database, login, empty password, and malformed escapes', () => {
  const invalidUris = [
    'postgres://scrolith_migrator:synthetic@attacker.example:5432/scrolith',
    'postgres://scrolith_migrator:synthetic@psql-scrolith-prod-sea-2026.postgres.database.azure.com:6432/scrolith',
    'postgres://scrolith_migrator:synthetic@psql-scrolith-prod-sea-2026.postgres.database.azure.com/other',
    'postgres://other_role:synthetic@psql-scrolith-prod-sea-2026.postgres.database.azure.com:5432/scrolith',
    'postgres://scrolith_migrator:@psql-scrolith-prod-sea-2026.postgres.database.azure.com:5432/scrolith',
    'postgres://scrolith_migrator:bad%Q1@psql-scrolith-prod-sea-2026.postgres.database.azure.com:5432/scrolith',
    'postgres://scrolith_migrator:bad%0Avalue@psql-scrolith-prod-sea-2026.postgres.database.azure.com:5432/scrolith',
  ];

  for (const uri of invalidUris) {
    const result = parseConnectionUri(uri);
    assert.equal(result.status, 78, `expected safe rejection for ${uri.replace(/:.+@/, ':<redacted>@')}`);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Rejected migrator connection URI/);
    assert.doesNotMatch(result.stderr, /synthetic|bad%/);
  }
});

test('operator wrapper uses fixed SQL pins, TLS hostname verification, and no password environment variable', async () => {
  const wrapper = await readFile(runnerPath, 'utf8');
  const syntax = spawnSync(process.env.POSIX_SHELL || '/bin/sh', ['-n', runnerPath], {
    encoding: 'utf8',
    timeout: 5_000,
    windowsHide: true,
  });

  assert.equal(syntax.status, 0, syntax.stderr);
  assert.match(wrapper, /PGSSLMODE='verify-full'/);
  assert.match(wrapper, /PGSSLROOTCERT="\$ca_bundle"/);
  assert.match(wrapper, /psql -X -w -v ON_ERROR_STOP=1/);
  assert.match(wrapper, /chmod 600 "\$pgpass_file"/);
  assert.match(wrapper, /expected_source_commit="\$source_commit"/);
  assert.match(wrapper, /expected_policy_source_commit="\$policy_commit"/);
  assert.doesNotMatch(wrapper, /export\s+PGPASSWORD=/);
  assert.doesNotMatch(wrapper, /set\s+-[^\n]*x/);
});

test('admin wrapper uses only hidden psql password prompts for the fixed administrator target', async () => {
  const wrapper = await readFile(adminRunnerPath, 'utf8');
  const syntax = spawnSync(process.env.POSIX_SHELL || '/bin/sh', ['-n', adminRunnerPath], {
    encoding: 'utf8',
    timeout: 5_000,
    windowsHide: true,
  });

  assert.equal(syntax.status, 0, syntax.stderr);
  assert.match(wrapper, /case .*open.*close/s);
  assert.match(wrapper, /admin_user='scrolith_bootstrap'/);
  assert.match(wrapper, /PGSSLMODE='verify-full'/);
  assert.match(wrapper, /PGSSLROOTCERT="\$ca_bundle"/);
  assert.match(wrapper, /PGPASSFILE='\/dev\/null'/);
  assert.match(wrapper, /psql -X -W -v ON_ERROR_STOP=1/);
  assert.match(wrapper, /expected_policy_source_commit="\$policy_commit"/);
  assert.doesNotMatch(wrapper, /export\s+PGPASSWORD=/);
  assert.doesNotMatch(wrapper, /set\s+-[^\n]*x/);
});

test('migrator session SQL opens only LOGIN and closes with a zero-session assertion', async () => {
  const [openSql, closeSql] = await Promise.all([
    readFile(openSessionPath, 'utf8'),
    readFile(closeSessionPath, 'utf8'),
  ]);

  for (const sql of [openSql, closeSql]) {
    assert.match(sql, /scrolith-production-target-guard\.sql/);
    assert.match(sql, /current_user <> approved_admin/);
    assert.match(sql, /rolcreaterole/);
    assert.match(sql, /membership\.admin_option/);
    assert.match(sql, /NOT membership\.inherit_option/);
    assert.match(sql, /NOT membership\.set_option/);
    assert.match(sql, /pg_read_all_stats/);
    assert.match(sql, /pg_monitor/);
    assert.doesNotMatch(sql, /ALTER\s+ROLE\s+scrolith_migrator\s+PASSWORD/i);
    assert.doesNotMatch(sql, /GRANT\s+.+\s+TO\s+scrolith_migrator/i);
    assert.doesNotMatch(sql, /pg_terminate_backend/i);
  }

  assert.match(openSql, /ALTER ROLE scrolith_migrator LOGIN/);
  assert.match(openSql, /AND NOT rolcanlogin/);
  assert.match(closeSql, /ALTER ROLE scrolith_migrator NOLOGIN/);
  assert.match(closeSql, /ALTER ROLE scrolith_migrator NOLOGIN;[\s\S]*?COMMIT;[\s\S]*?DO \$verify_migrator_close\$/);
  assert.match(closeSql, /RAISE EXCEPTION 'migrator NOLOGIN was restored, but active migrator sessions remain/);
});

test('guarded procedure files match the fixed reviewed source hashes', async () => {
  const expected = new Map([
    ['scrolith-production-target-guard.sql', 'd5c8182ab7ab00c45829df0e0f528f65060ed70f168a99ed3980036cdad76ef2'],
    ['scrolith-production-user-language-preferences-preflight.sql', '19d104f63c13792f95d9043ec1acf5582d34ec67ef1b2e4c1c2f15a9318f42de'],
    ['scrolith-production-user-language-preferences-apply.sql', 'e40c6174c716ee0f4ad853bc9b1e75c59ff0604dbef0438b7be6cec4cf8b9c9c'],
    ['scrolith-production-user-language-preferences-rollback.sql', '0c11f297b895acf9ba377fe3a4e322cff96a8833a4598848ee9f522705f1f722'],
  ]);

  for (const [name, expectedHash] of expected) {
    const contents = await readFile(resolve(repositoryRoot, 'deploy/postgres', name));
    const actualHash = createHash('sha256').update(contents).digest('hex');
    assert.equal(actualHash, expectedHash, `${name} must remain byte-identical to procedure commit c3f5a072`);
  }
});
