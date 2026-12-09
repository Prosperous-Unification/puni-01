import { expect, test } from 'bun:test';
import { testEnv } from '@puni-monorepo/shared-testing';
import { stampOf } from './reply-round';

const at = '2031-04-05T06:07:08.000Z';
const token = ['ghp', '0'.repeat(36)].join('_');
const address = ['10', '1', '2', '3'].join('.');
const looked = {
  output: { head: 'abc1234', tree: 'a'.repeat(64), missing: [] },
  meta: { finishedAt: at, puniVersion: '1.0.0' },
};
const tokens = { input: 3, output: 'missing' } as const;
const tried = (model: string, agent = 'fake') =>
  ({
    kind: 'performed',
    tries: [{ strategy: 'cli', agent, model, effort: undefined, tokens }],
  }) as const;

/** The stamp of a reply of `ask` by `actor` on `host`, made by `model`. */
function stamped(actor: string, host: string, model: string) {
  const env = testEnv('/srv/run');
  return stampOf(
    'ask',
    undefined,
    looked,
    { ...env, host: { ...env.host, id: host }, actor: { kind: 'person', id: actor } },
    {
      made: tried(model),
      refusals: [{ code: 'judge', judged: 'source', made: tried('a', `at ${address}`) }],
    },
    ['/srv/run'],
  );
}

test('[p10] [smoke] a stamp withholds what no record may hold of who made the reply, where and how', () => {
  expect(stamped(token, `at ${address}`, '/srv/run/model')).toEqual({
    ...{ node: 'ask', startedAt: at, endedAt: at, puni: '1.0.0' },
    ...{ head: 'abc1234', tree: 'a'.repeat(64) },
    actor: { kind: 'person', id: 'withheld' },
    host: 'withheld',
    made: {
      kind: 'performed',
      tries: [{ strategy: 'cli', agent: 'fake', model: 'withheld', tokens }],
    },
    refusals: [
      {
        ...{ code: 'judge', judged: 'source' },
        made: {
          kind: 'performed',
          tries: [{ strategy: 'cli', agent: 'withheld', model: 'a', tokens }],
        },
      },
    ],
  });
});

test('[p30] a stamp says everything else as it is', () => {
  expect(stamped('ada', 'a-host', 'm-1')).toMatchObject({
    actor: { kind: 'person', id: 'ada' },
    host: 'a-host',
    made: { tries: [{ model: 'm-1' }] },
  });
});
