/**
 * Avatar reliability, social logos, and role-policy behavior.
 * Run: node --import tsx --test tests/unit/avatarSocialAdminHardening.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  resolveTestDependencyFile,
  resolveTestDependencyRoot
} from './testDependencyRoots.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../..');
const backendRoot = resolveTestDependencyRoot('SCROLITH_TEST_BACKEND_ROOT', 'backend sources');

const avatar = readFileSync(join(root, 'src/components/common/EnterpriseAvatar.tsx'), 'utf8');
const social = readFileSync(join(root, 'src/auth/AuthSocialButtons.tsx'), 'utf8');
const profilePhoto = readFileSync(join(root, 'src/utils/profilePhoto.ts'), 'utf8');
const messaging = readFileSync(join(root, 'src/services/messaging.ts'), 'utf8');
const msgCtrl = readFileSync(
  resolveTestDependencyFile(backendRoot, 'src/controllers/messages.controller.ts', 'messages controller'),
  'utf8'
);
const rbac = readFileSync(
  resolveTestDependencyFile(backendRoot, 'src/services/rbac.service.ts', 'RBAC service'),
  'utf8'
);
const rolePolicyPath = resolveTestDependencyFile(
  backendRoot,
  'src/utils/security/isProductionRuntime.ts',
  'authoritative role policy'
);
const { isAuthoritativeAdminRole, isLocalOnlyDevBypassAllowed } = await import(pathToFileURL(rolePolicyPath).href);

function withEnvironment(values: Record<string, string | undefined>, run: () => void) {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    run();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('EnterpriseAvatar retries and prefers eager loading', () => {
  assert.match(avatar, /loading = 'eager'/);
  assert.match(avatar, /failCountRef/);
  assert.match(avatar, /retryToken/);
  assert.match(avatar, /profilePhotoFileId/);
});

test('Social auth uses durable SVG data-uri logos', () => {
  assert.match(social, /GOOGLE_LOGO_DATA_URI/);
  assert.match(social, /LINKEDIN_LOGO_DATA_URI/);
  assert.match(social, /data:image\/svg\+xml/);
  assert.doesNotMatch(social, /9c7e50a1-12d1-4b20-9655-54cd30b0961b/);
});

test('Profile photo candidates prioritize file ids', () => {
  assert.match(profilePhoto, /profilePhotoFileId/);
  assert.match(profilePhoto, /Prefer file-id based content URLs/);
});

test('Messaging participant normalization keeps profilePhotoFileId', () => {
  assert.match(messaging, /profilePhotoFileId/);
  assert.match(messaging, /avatarUrl/);
});

test('Admin role policy accepts only its explicit administrative role names', () => {
  for (const role of ['admin', 'superadmin', 'super_admin', 'platform_admin', 'platformadmin', 'owner']) {
    assert.equal(isAuthoritativeAdminRole(role), true, `${role} should be an accepted authoritative role`);
  }
  for (const role of ['', 'not_admin', 'administratorish', 'super-admin-extra', 'owner2', null, undefined, 0, {}, { role: 'admin' }]) {
    assert.equal(isAuthoritativeAdminRole(role), false, `${String(role)} must not match by substring`);
  }
});

// The production middleware chain is exercised as HTTP in the exact pinned
// candidate CMS authorization suite by the disposable PostgreSQL role harness.
// This unit suite tests the shared authoritative policy as executable code.

test('development admin bypass requires an explicit local marker and rejects production or managed runtimes', () => {
  const keys = {
    NODE_ENV: process.env.NODE_ENV,
    ALLOW_DEV_BYPASS_LOCAL_ONLY: process.env.ALLOW_DEV_BYPASS_LOCAL_ONLY,
    CONTAINER_APP_NAME: process.env.CONTAINER_APP_NAME,
    CONTAINER_APP_REVISION: process.env.CONTAINER_APP_REVISION,
    K_SERVICE: process.env.K_SERVICE,
  };
  withEnvironment({
    NODE_ENV: 'development', ALLOW_DEV_BYPASS_LOCAL_ONLY: undefined,
    CONTAINER_APP_NAME: undefined, CONTAINER_APP_REVISION: undefined, K_SERVICE: undefined,
  }, () => assert.equal(isLocalOnlyDevBypassAllowed(), false, 'development alone is insufficient'));
  withEnvironment({
    NODE_ENV: 'development', ALLOW_DEV_BYPASS_LOCAL_ONLY: 'true',
    CONTAINER_APP_NAME: undefined, CONTAINER_APP_REVISION: undefined, K_SERVICE: undefined,
  }, () => assert.equal(isLocalOnlyDevBypassAllowed(), true, 'explicit local-only test opt-in is accepted'));
  withEnvironment({
    NODE_ENV: 'test', ALLOW_DEV_BYPASS_LOCAL_ONLY: 'true',
    CONTAINER_APP_NAME: 'candidate-app', CONTAINER_APP_REVISION: undefined, K_SERVICE: undefined,
  }, () => assert.equal(isLocalOnlyDevBypassAllowed(), false, 'managed container identity makes runtime production-like'));
  withEnvironment({
    NODE_ENV: 'production', ALLOW_DEV_BYPASS_LOCAL_ONLY: 'true',
    CONTAINER_APP_NAME: undefined, CONTAINER_APP_REVISION: undefined, K_SERVICE: undefined,
  }, () => assert.equal(isLocalOnlyDevBypassAllowed(), false, 'production cannot use local bypass'));
  assert.deepEqual({
    NODE_ENV: process.env.NODE_ENV,
    ALLOW_DEV_BYPASS_LOCAL_ONLY: process.env.ALLOW_DEV_BYPASS_LOCAL_ONLY,
    CONTAINER_APP_NAME: process.env.CONTAINER_APP_NAME,
    CONTAINER_APP_REVISION: process.env.CONTAINER_APP_REVISION,
    K_SERVICE: process.env.K_SERVICE,
  }, keys, 'environment is restored after each policy case');
});

test('Messaging backend selects profilePhotoFileId', () => {
  assert.match(msgCtrl, /profilePhotoFileId: true/);
  assert.match(msgCtrl, /\/api\/files\/content\//);
});

test('RBAC seeds users manage and marketing subscriber permissions', () => {
  assert.match(rbac, /users\.update/);
  assert.match(rbac, /users\.delete/);
  assert.match(rbac, /marketing\.subscribers\.read/);
  assert.match(rbac, /marketing\.subscribers\.manage/);
});
