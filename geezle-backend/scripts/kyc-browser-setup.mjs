process.on('unhandledRejection', () => { process.stderr.write('Disposable fixture setup failed.\n'); process.exitCode = 1; });
import assert from 'node:assert/strict';
import pg from 'pg';
import { BlobServiceClient } from '@azure/storage-blob';

assert.equal(process.env.CI, 'true');
assert.equal(process.env.KYC_ACCEPTANCE_DISPOSABLE, 'true');
assert.equal(process.env.AZURE_STORAGE_CONNECTION_STRING, 'UseDevelopmentStorage=true');
const db = new URL(process.env.DATABASE_URL ?? '');
assert.equal(db.hostname, '127.0.0.1');
assert.equal(db.port, '5432');
assert.equal(db.pathname, '/scrolith_test');
const container = BlobServiceClient.fromConnectionString('UseDevelopmentStorage=true').getContainerClient('uploads');
await container.createIfNotExists({ access: undefined });
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  const settings = {
    masterEnabled: true, emergencyDisabled: false,
    endpoints: { login: true, signup: true, forgot_password: true, password_reset: true },
    difficulty: 'easy',
    challengeTypes: {
      arithmetic: true, sequence: false, shape_count: false, icon_count: false,
      largest_number: false, smallest_number: false, odd_even: false, color: false,
      emoji: false, pattern: false, logic: false, time: false, object: false,
      word: false, letter: false, common_sense: false
    },
    behavior: { alwaysVerify: true, riskBased: false, rememberDevice: false, skipLoggedInUsers: false, skipVerifiedSession: false }
  };
  await client.query(
    'INSERT INTO "HumanVerificationSettings" ("id", "scope", "data", "createdAt", "updatedAt") VALUES ($1, $2, $3::jsonb, now(), now()) ON CONFLICT ("scope") DO UPDATE SET "data" = EXCLUDED."data", "updatedAt" = now()',
    ['scrolith-ci-human-verification', 'default', JSON.stringify(settings)]
  );
} finally {
  await client.end();
}
