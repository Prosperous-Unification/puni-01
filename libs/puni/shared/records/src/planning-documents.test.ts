import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PuniWorkflowPoint } from '@puni-monorepo/shared-points';
import type { PuniReplyStamp } from '@puni-monorepo/shared-workflow';
import type { PuniStoredReplyStamp } from './document-parts';
import type { PuniPlanForm2 } from './plan-form-2';
import { readRecordData, recordDataSchemas } from './record-data';

const at = '2031-04-05T06:07:08.000Z';
const hash = 'a'.repeat(64);
// These assignments compile only while a stamp of the engine is one a document can keep.
const made: PuniReplyStamp['made'] = {
  kind: 'performed',
  tries: [
    {
      strategy: 'cli',
      agent: 'an-agent',
      model: 'a-model',
      effort: 'high',
      tokens: { input: 10, output: 'missing' },
    },
  ],
};
const rounds: PuniReplyStamp = {
  made,
  refusals: [
    { code: 'schema', made },
    { code: 'judge', judged: 'duplicates', made: { kind: 'handedOut' } },
  ],
};
const stamp: PuniStoredReplyStamp = {
  id: 'S1',
  node: 'ask',
  startedAt: at,
  endedAt: at,
  actor: { kind: 'agent', id: 'an-agent' },
  host: 'a-host',
  puni: '1.0.0',
  head: 'abc1234',
  tree: hash,
  ...rounds,
};
// Compiles only while a point a plan keeps reads as one of the points library.
type KeptPoint = PuniPlanForm2['points'][number] extends PuniWorkflowPoint ? true : never;
const kept: KeptPoint = true;

const filed = JSON.parse(
  readFileSync(join(import.meta.dir, 'filed-data', 'plan-6.json'), 'utf8'),
) as PuniPlanForm2;
const plan = { ...filed, rounds: [stamp] };
const read = (document: object) =>
  readRecordData(
    'plan',
    `# Title\n\n\`\`\`json puni-data\n${JSON.stringify(document)}\n\`\`\`\n`,
    recordDataSchemas,
  );

/** The plan with the value at `path` replaced; `undefined` removes it. */
function change(path: string, value: unknown): object {
  const copy: unknown = structuredClone(plan);
  const keys = path.split('.');
  const last = keys.pop() ?? '';
  let place = copy;
  for (const key of keys) {
    if (typeof place !== 'object' || place === null) throw new Error(`no ${path}`);
    place = Reflect.get(place, key);
  }
  if (typeof place !== 'object' || place === null) throw new Error(`no ${path}`);
  Reflect.set(place, last, value);
  if (typeof copy !== 'object' || copy === null) throw new Error('no document');
  return copy;
}

describe('[p10] a plan', () => {
  test('a valid one is read whole', () => {
    const document: unknown = JSON.parse(JSON.stringify(plan));
    expect(read(plan)).toEqual({ kind: 'document', document });
    expect(kept).toBe(true);
  });

  test.each([['settings', { deeper: { anything: null } }]] as const)(
    'it may hold another %s',
    (path, value) => {
      expect(read(change(path, value)).kind).toBe('document');
    },
  );

  test('it may end before it has a draft', () => {
    const ended = Object.fromEntries(
      Object.entries(plan).filter(([key]) => key !== 'plan' && key !== 'acceptance'),
    );
    const dead = { ...ended, outcome: 'abandoned', reason: 'No longer wanted.' };
    expect(read(dead).kind).toBe('document');
    expect(read({ ...dead, outcome: 'accepted' }).kind).toBe('invalid');
    expect(read({ ...dead, reason: undefined }).kind).toBe('invalid');
  });

  test.each([
    ['extra', 1],
    ['schema', 'puni.plan/7'],
    ['schema', 'puni.plan/8'],
    ['run.workflow', undefined],
    ['points.0.status', undefined],
    ['points.0.impact', 11],
    ['points.0.resolution.by', 'agent'],
    ['plan.design.requirements.0.points', 'f-1'],
    ['plan.workItems.0.number', 'one'],
    ['plan.workItems.0.delivery', 'email'],
    ['plan.workItems.0.priority', 0],
    ['plan.workItems.0.estimates.0.optimistic', -1],
    ['reviews.0.verdict', 'fine'],
    ['rounds.0.made.kind', 'guessed'],
    ['rounds.0.refusals.1.code', undefined],
    ['rounds.0.refusals.0.made', undefined],
    ['rounds.0.refusals.1.made.kind', 'guessed'],
    ['rounds.0.refusals.0.made.tries.0.text', 'Some words.'],
    ['run.startedAt', 'yesterday'],
  ] as const)('one whose %s is %p is invalid', (path, value) => {
    expect(read(change(path, value))).toMatchObject({ kind: 'invalid' });
  });

  test('one made together is read by puni.plan/8, which holds what was agreed and what can be tried', () => {
    const together = JSON.parse(
      readFileSync(join(import.meta.dir, 'filed-data', 'plan-8.json'), 'utf8'),
    ) as PuniPlanForm2;
    expect(read(together)).toEqual({ kind: 'document', document: together });
    expect(read({ ...together, schema: 'puni.plan/7' })).toMatchObject({ kind: 'invalid' });
    if (!('agreed' in together)) throw new Error('the sample agrees nothing');
    expect(read({ ...together, agreed: { ...together.agreed, extra: 1 } })).toMatchObject({
      kind: 'invalid',
    });
  });

  test('one filed before plans had a block holds none', () => {
    expect(readRecordData('plan', 'Body.', recordDataSchemas)).toEqual({ kind: 'none' });
  });
});
