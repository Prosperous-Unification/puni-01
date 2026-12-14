import { expect, mock, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { pullRequestEffect } from './pull-request-effect';

test('[p10] [smoke] refuses an unpinned PR target before consulting the forge', () => {
  const provider = {
    requests: mock(() => Promise.resolve([])),
    open: mock(() => Promise.resolve()),
  };
  throws(
    () =>
      pullRequestEffect(
        { repository: 'example/work', baseBranch: 'main', headBranch: 'run-42', head: 'HEAD' },
        provider,
      ),
    /the pull request target must pin an exact Git commit/u,
  );
  expect(provider.requests).not.toHaveBeenCalled();
  expect(provider.open).not.toHaveBeenCalled();
});
