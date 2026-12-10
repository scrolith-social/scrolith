/**
 * Phase 5.1 — enterprise composer draft + attachment + publish-guard contracts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  canPublishWithAttachments,
  COMPOSER_MAX_ATTACHMENTS,
  inferComposerMediaKind,
  validateComposerFile
} from '../../src/components/composer/composerAttachments.ts';
import { createPublishGuard } from '../../src/components/composer/composerPublishGuard.ts';
import {
  composerEntryCard,
  composerModalShell,
  composerPrimaryBtn
} from '../../src/components/composer/composerClasses.ts';

test('composer draft key is namespaced by user surface and identity', async () => {
  const { buildComposerDraftKey } = await import('../../src/components/composer/composerDraftStore.ts');
  const key = buildComposerDraftKey({
    userId: 'user-1',
    surface: 'member-home',
    identityId: 'page-9'
  });
  assert.match(key, /user-1/);
  assert.match(key, /member-home/);
  assert.match(key, /page-9/);
});

test('composer draft meaningfulness ignores empty drafts', async () => {
  const { isComposerDraftMeaningful } = await import('../../src/components/composer/composerDraftStore.ts');
  assert.equal(isComposerDraftMeaningful({ title: '', content: '  ' }), false);
  assert.equal(isComposerDraftMeaningful({ content: 'Hello network' }), true);
  assert.equal(isComposerDraftMeaningful({ topic: 'AI' }), true);
});

test('composer draft save/load/clear round-trip through browser sessionStorage', async () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const values = new Map<string, string>();
  const sessionStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key)
  };

  const browserWindow = Object.freeze({ sessionStorage });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    enumerable: true,
    value: browserWindow
  });

  try {
    const { buildComposerDraftKey, clearComposerDraft, loadComposerDraft, saveComposerDraft } =
      await import('../../src/components/composer/composerDraftStore.ts');
    assert.equal((globalThis as any).window, browserWindow, 'the fixture is installed on the same global used by the module');
    assert.equal((globalThis as any).window.sessionStorage, sessionStorage);
    const key = buildComposerDraftKey({ userId: 'u', surface: 'member-home', identityId: 'user' });
    clearComposerDraft(key);
    assert.equal(loadComposerDraft(key), null);
    assert.equal(saveComposerDraft(key, { content: 'Draft body', visibility: 'public' }), true);
    const loaded = loadComposerDraft(key);
    assert.ok(loaded);
    assert.equal(loaded?.content, 'Draft body');
    clearComposerDraft(key);
    assert.equal(loadComposerDraft(key), null);
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('composer draft helpers safely no-op without a browser window', async () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: undefined });
  try {
    const { buildComposerDraftKey, clearComposerDraft, loadComposerDraft, saveComposerDraft } =
      await import('../../src/components/composer/composerDraftStore.ts');
    const key = buildComposerDraftKey({ userId: 'u', surface: 'member-home', identityId: 'user' });
    assert.equal(saveComposerDraft(key, { content: 'Draft body' }), false);
    assert.equal(loadComposerDraft(key), null);
    assert.doesNotThrow(() => clearComposerDraft(key));
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('attachment validation rejects empty and oversized images', () => {
  const empty = new File([], 'empty.png', { type: 'image/png' });
  const emptyResult = validateComposerFile(empty);
  assert.equal(emptyResult.ok, false);

  const big = new File([new Uint8Array(30 * 1024 * 1024)], 'big.png', { type: 'image/png' });
  const bigResult = validateComposerFile(big);
  assert.equal(bigResult.ok, false);

  const ok = new File([new Uint8Array(1024)], 'ok.png', { type: 'image/png' });
  const okResult = validateComposerFile(ok, { currentCount: 0 });
  assert.equal(okResult.ok, true);
  if (okResult.ok) assert.equal(okResult.kind, 'image');
});

test('attachment limit is enforced', () => {
  const file = new File([new Uint8Array(10)], 'a.png', { type: 'image/png' });
  const result = validateComposerFile(file, {
    currentCount: COMPOSER_MAX_ATTACHMENTS,
    maxAttachments: COMPOSER_MAX_ATTACHMENTS
  });
  assert.equal(result.ok, false);
});

test('inferComposerMediaKind classifies common types', () => {
  assert.equal(inferComposerMediaKind({ type: 'image/jpeg', name: 'a.jpg' }), 'image');
  assert.equal(inferComposerMediaKind({ type: 'video/mp4', name: 'a.mp4' }), 'video');
  assert.equal(inferComposerMediaKind({ type: 'application/pdf', name: 'a.pdf' }), 'document');
});

test('canPublishWithAttachments blocks uploading or errored media', () => {
  assert.equal(canPublishWithAttachments([{ uploading: true }]).ok, false);
  assert.equal(canPublishWithAttachments([{ error: 'fail' }]).ok, false);
  assert.equal(canPublishWithAttachments([{ id: 'f1' }]).ok, true);
  assert.equal(canPublishWithAttachments([{ id: undefined } as any]).ok, false);
});

test('publish guard is single-flight', () => {
  const guard = createPublishGuard();
  assert.equal(guard.tryBegin(), true);
  assert.equal(guard.tryBegin(), false);
  assert.equal(guard.isBusy(), true);
  guard.end();
  assert.equal(guard.tryBegin(), true);
  guard.end();
});

test('composer class contracts avoid layout-lift transforms', () => {
  assert.match(composerEntryCard, /rounded-2xl/);
  assert.equal(composerEntryCard.includes('-translate-y'), false);
  assert.match(composerModalShell, /max-w-3xl/);
  assert.match(composerPrimaryBtn, /rounded-full/);
});
