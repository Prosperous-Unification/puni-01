import { beforeAll, expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  removeScratchDirectoriesAfterAll,
  removeScratchDirectoriesAfterEach,
} from '@puni-monorepo/shared-testing';
import { buildCandidateTemplate, openCandidates, plain } from './candidate.test-host';

const shared = removeScratchDirectoriesAfterAll();
const scratch = removeScratchDirectoriesAfterEach();
let template = '';

beforeAll(() => {
  template = buildCandidateTemplate(shared);
});

/** The names of the reader worktrees under the private worktrees of `root`. */
function readers(root: string): string[] {
  return plain(root, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((line) => line.startsWith('worktree ') && line.includes('/.git/puni/candidates/read-'))
    .map((line) => line.slice(line.lastIndexOf('/') + 1));
}

test('[p20] a read removes its own worktree and the stale ones a killed reader left, and keeps a fresh one', () => {
  const host = openCandidates(scratch, template);
  const head = plain(host.root, 'rev-parse', 'HEAD');
  const candidates = join(host.root, '.git', 'puni', 'candidates');
  const fresh = `read-${String(Date.now())}-0aa4d2a8-2f4a-4a8e-9b7e-000000000001`;
  const stale = `read-${String(Date.now() - 2 * 60 * 60 * 1000)}-0aa4d2a8-2f4a-4a8e-9b7e-000000000002`;
  const earlier = 'read-0aa4d2a8-2f4a-4a8e-9b7e-000000000003';
  for (const name of [fresh, stale, earlier]) {
    plain(host.root, 'worktree', 'add', '-q', '--detach', join(candidates, name), head);
  }

  const listed = host.remoteRecords.read(host.root, (files) => files.root.length > 0);

  expect(listed).toBe(true);
  expect(readers(host.root)).toEqual([fresh]);
});
