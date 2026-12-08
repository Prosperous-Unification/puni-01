import { expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { testEnv } from '@puni-monorepo/shared-testing';
import { readRecord } from './graph-run-record';

const env = testEnv('/w');
const record = {
  version: 5,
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

test('[p20] a record keeps the commit its run started at, and one from before that has none', () => {
  const startCommit = 'a'.repeat(40);
  expect(readRecord({ ...record, startCommit }, 'x.sqlite').startCommit).toBe(startCommit);
  expect(readRecord(record, 'x.sqlite')).not.toHaveProperty('startCommit');
});

test.each([7, 'HEAD', 'abc1234'])('[p30] a start commit that is %p is refused', (startCommit) => {
  throws(
    () => readRecord({ ...record, startCommit }, 'x.sqlite'),
    /x\.sqlite has a start commit that is not the full hash of one/u,
  );
});

test('[p30] a version 4 record reads with no run digest, and one that claims a run digest is refused', () => {
  const runDigest = 'b'.repeat(64);
  expect(readRecord({ ...record, runDigest }, 'x.sqlite').runDigest).toBe(runDigest);
  expect(readRecord({ ...record, version: 4 }, 'x.sqlite')).not.toHaveProperty('runDigest');
  throws(
    () => readRecord({ ...record, version: 4, runDigest }, 'x.sqlite'),
    /x\.sqlite has a run digest that is not a version 5 record's text/u,
  );
});

test('[p20] a version 5 record keeps how its run ended, and an older one that claims an end is refused', () => {
  const ended = { at: '2031-04-05T07:00:00.000Z', by: env.actor, reason: 'not needed' };
  expect(readRecord({ ...record, ended }, 'x.sqlite').ended).toEqual(ended);
  throws(
    () => readRecord({ ...record, version: 4, ended }, 'x.sqlite'),
    /x\.sqlite has an end that is not a version 5 record's end of a run/u,
  );
});
