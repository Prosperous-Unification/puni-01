import { afterEach, beforeEach, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finalReviewRun } from '@puni-monorepo/shared-plan';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';
import { openReviewHost, type PuniTestReviewHost } from './review.test-host';

const scratchDirectories = removeScratchDirectoriesAfterEach();

let host: PuniTestReviewHost;

beforeEach(() => {
  host = openReviewHost(scratchDirectories);
});
afterEach(async () => {
  await host.close();
});

test('[p20] the final review rerun the build names files beside an earlier final review of the same day', async () => {
  const plan = { plan: { record: { title: 'Proven bugs' } } } as never;
  const run = finalReviewRun(plan, { id: 'code-quality', version: '2' }, 'REV');
  const title = /--input title="([^"]+)"/u.exec(run)?.[1] ?? '';
  expect(title).toBe('Final review of Proven bugs');

  const first = join(host.parent, 'first.json');
  await host.start(first);
  await host.complete(first);
  const completed = { runs: [0, 0], findings: [], points: [] };
  const filed = await host.file(first, { title, completed });

  // The build refused that review (blocking findings, or no bug-proofs line); the owner fixes the
  // code at a new commit and reruns exactly the command the build named, the same day.
  writeFileSync(join(host.root, 'fix.txt'), 'fixed\n');
  host.git(host.root, 'add', 'fix.txt');
  host.git(host.root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'fix');
  const rerun = join(host.parent, 'rerun.json');
  await host.start(rerun);
  await host.complete(rerun);

  const refiled = await host.file(rerun, { title, completed });
  expect(refiled.path).not.toBe(filed.path);
  expect(refiled.path.startsWith(filed.path.replace(/\.md$/u, '-'))).toBe(true);
});

// Hosted qualification range fixture.
