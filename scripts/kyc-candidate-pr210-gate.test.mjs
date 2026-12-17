import assert from 'node:assert/strict';
import test from 'node:test';
import { validatePr210Prerequisite } from './kyc-candidate-pr210-gate.mjs';

const head = 'a'.repeat(40);
const pr = {
  number: 210,
  state: 'closed',
  merged: true,
  user: { login: 'repository-owner' },
  base: { ref: 'main', repo: { full_name: 'scrolith-social/scrolith' } },
  head: { sha: head, repo: { full_name: 'scrolith-social/scrolith' } }
};

test('PR #210 prerequisite accepts merged main PR only with a final-head independent approval', () => {
  const reviews = [{
    user: { login: 'independent-reviewer' },
    state: 'APPROVED',
    commit_id: head,
    submitted_at: '2026-12-01T00:00:00Z'
  }];
  assert.equal(validatePr210Prerequisite(pr, reviews), true);
});

test('PR #210 prerequisite rejects unmerged, wrong-base, stale-approval and self-approval states', () => {
  const exactReview = [{
    user: { login: 'independent-reviewer' }, state: 'APPROVED', commit_id: head, submitted_at: '2026-12-01T00:00:00Z'
  }];
  assert.throws(() => validatePr210Prerequisite({ ...pr, merged: false }, exactReview));
  assert.throws(() => validatePr210Prerequisite({ ...pr, base: { ...pr.base, ref: 'backend/main' } }, exactReview));
  assert.throws(() => validatePr210Prerequisite(pr, [{ ...exactReview[0], commit_id: 'b'.repeat(40) }]));
  assert.throws(() => validatePr210Prerequisite(pr, [{
    user: { login: 'repository-owner' }, state: 'APPROVED', commit_id: head, submitted_at: '2026-12-01T00:00:00Z'
  }]));
  assert.throws(() => validatePr210Prerequisite(pr, [
    { ...exactReview[0], state: 'APPROVED' },
    { ...exactReview[0], state: 'CHANGES_REQUESTED', submitted_at: '2026-12-02T00:00:00Z' }
  ]));
});
