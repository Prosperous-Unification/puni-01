import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { CallRefused } from '@puni-monorepo/shared-service';
import { testEnv } from '@puni-monorepo/shared-testing';
import { type AnswerEntry, inTime } from './answer-entries';
import { createInspectionServices } from './inspection-services.feature';

const answer = (id: string, ticket = 1): AnswerEntry => ({
  id,
  ticket,
  kind: 'answer',
  question: 'Q1',
  version: 1,
  choice: 'Q1.a',
});
const taken: AnswerEntry = { id: 'taken-1', ticket: 1, kind: 'taken' };

/** The answer service over a file into which another process writes `between` just before an append. */
function open(between: AnswerEntry) {
  const entries: AnswerEntry[] = [];
  const files = {
    read: () => [...entries],
    append: (_path: string, entry: AnswerEntry) => void entries.push(between, entry),
  };
  const services = createInspectionServices({ answersFiles: files });
  return (entry: AnswerEntry) =>
    services['navigator inspection answer']
      .run({ input: { state: 's', entry }, env: testEnv('/work') })
      .then(({ output }) => output);
}

describe('two processes at the answers file', () => {
  test('what came in just before the closing is in what the closing answers', async () => {
    const { reply } = await open(answer('late'))(taken);
    expect(reply.answers.map(({ id }) => id)).toEqual(['late']);
  });

  test('what came in just after it is refused to the owner, also when sent again', async () => {
    const keep = open(taken);
    await rejects(keep(answer('late')), CallRefused);
    await rejects(keep(answer('late')), CallRefused);
    expect((await keep(answer('next', 2))).reply.answers.map(({ id }) => id)).toEqual(['next']);
  });

  test('an entry counts unless a finish of its ticket was taken before it', () => {
    const kept = inTime([answer('a'), taken, answer('b'), answer('c', 2), taken]);
    expect(kept.map(({ id }) => id)).toEqual(['a', 'taken-1', 'c', 'taken-1']);
  });
});
