#!/usr/bin/env node

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function validatePr210Prerequisite(pr, reviews) {
  if (!pr || pr.number !== 210 || pr.state !== 'closed' || pr.merged !== true ||
      pr.base?.ref !== 'main' || pr.base?.repo?.full_name !== 'scrolith-social/scrolith' ||
      !/^[a-f0-9]{40}$/.test(pr.head?.sha ?? '') ||
      pr.head?.repo?.full_name !== 'scrolith-social/scrolith' || !Array.isArray(reviews)) {
    throw new Error('PR #210 is not the approved, merged candidate workflow source.');
  }

  const latestByReviewer = new Map();
  for (const review of [...reviews].sort((left, right) =>
    String(left.submitted_at).localeCompare(String(right.submitted_at)))) {
    const login = review?.user?.login;
    if (typeof login === 'string' &&
        login.toLowerCase() !== pr.user?.login?.toLowerCase() &&
        ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)) {
      latestByReviewer.set(login.toLowerCase(), review);
    }
  }

  const exactHeadApproval = [...latestByReviewer.values()].some((review) =>
    review.state === 'APPROVED' && review.commit_id === pr.head.sha);
  if (!exactHeadApproval) {
    throw new Error('PR #210 has no current independent approval on its merged head.');
  }
  return true;
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    throw new Error('PR #210 approval metadata is unavailable.');
  }
}

async function main() {
  const [prPath, reviewsPath] = process.argv.slice(2);
  if (!prPath || !reviewsPath) {
    process.stderr.write('Usage: node kyc-candidate-pr210-gate.mjs <pr.json> <reviews.json>\n');
    process.exitCode = 64;
    return;
  }
  try {
    const [pr, reviews] = await Promise.all([readJson(prPath), readJson(reviewsPath)]);
    validatePr210Prerequisite(pr, reviews);
    process.stdout.write('PR #210 merged after an independent approval on its final head.\n');
  } catch {
    process.stderr.write('PR #210 review/merge prerequisite is not satisfied; image build and publishing are blocked.\n');
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
