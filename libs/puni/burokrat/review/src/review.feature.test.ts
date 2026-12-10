import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';
import type { PuniTestReviewHost } from './review.test-host';

const scratchDirectories = removeScratchDirectoriesAfterEach();

describe('[p20] review', () => {
  let host: PuniTestReviewHost;

  beforeEach(async () => {
    // eslint-disable-next-line no-restricted-syntax -- a named case fails, not breaks, before what its fixture loads exists
    const { openReviewHost } = await import('./review.test-host');
    host = openReviewHost(scratchDirectories);
  });
  afterEach(async () => {
    await host.close();
  });

  test("a bare start of a commit review journals HEAD's brief at the state path", async () => {
    const state = join(host.parent, 'review.json');

    const task = await host.start(state);

    expect(task).toEqual({ ...host.brief(), kind: 'discover', run: 1 });
    expect(host.reviewJournal.read(state)).toEqual({ input: host.brief(), results: [] });
  });
});
