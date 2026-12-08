/**
 * Avatar reliability, social logos, admin SUPER_ADMIN access.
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
const adminMw = readFileSync(
  resolveTestDependencyFile(backendRoot, 'src/middleware/admin.middleware.ts', 'admin middleware'),
  'utf8'
);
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
const { isAuthoritativeAdminRole } = await import(pathToFileURL(rolePolicyPath).href);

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

test('Admin middleware delegates to the authoritative exact-role policy', () => {
  for (const role of ['admin', 'superadmin', 'super_admin', 'platform_admin', 'platformadmin', 'owner']) {
    assert.equal(isAuthoritativeAdminRole(role), true, `${role} should be an accepted authoritative role`);
  }
  for (const role of ['', 'not_admin', 'administratorish', 'super-admin-extra', 'owner2', null, undefined]) {
    assert.equal(isAuthoritativeAdminRole(role), false, `${String(role)} must not match by substring`);
  }
  assert.match(adminMw, /isAuthoritativeAdminRole\(user\.role\)/);
  assert.match(adminMw, /isAuthoritativeAdminRole\(staff\.role\?\.name\)/);
  assert.doesNotMatch(adminMw, /includes\(['"]admin['"]\)/);
  assert.doesNotMatch(adminMw, /roleName\s*===\s*['"]owner['"]/);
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
