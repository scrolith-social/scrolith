import test from 'node:test';
import assert from 'node:assert/strict';
import {
  requirePersistedProfilePhoto,
  saveProfilePhotoBeforeApplying
} from '../../src/profile/profilePhotoPersistence';

test('profile avatar state is applied only after the server persistence succeeds', async () => {
  let applied = false;
  await assert.rejects(saveProfilePhotoBeforeApplying(
    async () => { throw new Error('synthetic persistence failure'); },
    () => { applied = true; }
  ), /synthetic persistence failure/);
  assert.equal(applied, false);
});

test('profile avatar state uses the confirmed persisted result', async () => {
  const saved = { avatar: '/api/files/content/synthetic-image', profilePhotoFileId: 'synthetic-image' };
  let applied: typeof saved | null = null;
  const result = await saveProfilePhotoBeforeApplying(async () => saved, (value) => { applied = value; });
  assert.equal(result, saved);
  assert.equal(applied, saved);
});

test('profile avatar confirmation rejects a missing or different persisted file reference', () => {
  assert.throws(
    () => requirePersistedProfilePhoto({ avatar: '/api/files/content/other-image', profilePhotoFileId: 'other-image' }, 'synthetic-image'),
    /did not confirm/
  );
  assert.throws(
    () => requirePersistedProfilePhoto({ avatar: '/api/files/content/synthetic-image' }, 'synthetic-image'),
    /did not confirm/
  );
});
