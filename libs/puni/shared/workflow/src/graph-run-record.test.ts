import { expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { testEnv } from '@puni-monorepo/shared-testing';
import { readRecord } from './graph-run-record';

const env = testEnv('/w');
const record = {
  version: 4,
  runId: 'run-one',
  workflow: 'asking',
  definitionDigest: 'x',
  startedAt: '2031-04-05T06:07:08.000Z',
  startedBy: env.actor,
  inputs: {},
  env,
  attempts: {},
  paused: [],
};

test('a record keeps the commit its run started at, and one from before that has none', () => {
  const startCommit = 'a'.repeat(40);
  expect(readRecord({ ...record, startCommit }, 'x.sqlite').startCommit).toBe(startCommit);
  expect(readRecord(record, 'x.sqlite')).not.toHaveProperty('startCommit');
});

test.each([7, 'HEAD', 'abc1234'])('a start commit that is %p is refused', (startCommit) => {
  throws(
    () => readRecord({ ...record, startCommit }, 'x.sqlite'),
    /x\.sqlite has a start commit that is not the full hash of one/u,
  );
});
