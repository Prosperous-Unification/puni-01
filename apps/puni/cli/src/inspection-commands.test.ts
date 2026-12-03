import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { strictReplySchema } from '@puni-monorepo/shared-adapters';
import { inspectionReplies } from '@puni-monorepo/shared-inspection';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';
import { type InProcessPuni, openInProcessPuni } from './in-process.test-host';

const scratchDirectories = removeScratchDirectoriesAfterEach();

describe('the reply schemas of an inspection', () => {
  test.each(Object.entries(inspectionReplies))(
    '%s has a strict form with no union',
    (_, schema) => {
      const json = { ...schema.toJsonSchema({ dialect: null }) };
      const strict = strictReplySchema(json);
      expect(strict).toHaveProperty('schema');
      expect(JSON.stringify(strict)).not.toMatch(/"(?:anyOf|oneOf)"/u);
    },
  );
});

describe('navigator inspection in process', () => {
  let puni: InProcessPuni;
  beforeAll(() => {
    puni = openInProcessPuni();
  });
  afterAll(async () => {
    await puni.close();
  });

  test('answer appends to a file on the disk, once an id', async () => {
    const root = scratchDirectories.createDirectory('puni-inspection-');
    const file = join(root, 's.json.answers.jsonl');
    writeFileSync(file, '{"kind":"pinned","roots":["/w/pinned"],"ticket":1}\n');
    const line = 'navigator inspection answer --state s.json --ticket 1 --question Q1 --version 2';
    const answer = (id: string) =>
      puni.run([...line.split(' '), '--id', id, '--choice', 'Q1.a'], root);
    expect((await answer('one')).code).toBe(0);
    expect((await answer('two')).code).toBe(0);
    expect((await answer('one')).stdout).toContain('"added": false');
    const lines = readFileSync(file, 'utf8').trim().split('\n').slice(1);
    expect(lines.map((kept) => (JSON.parse(kept) as { id: string }).id)).toEqual(['one', 'two']);
  });

  test('advance refuses an inspection it cannot read', async () => {
    const run = await puni.run(['navigator', 'inspection', 'advance', '--input', '{}'], '/');
    expect(run).toEqual({
      code: 2,
      stdout: '',
      stderr: 'error: the inspection cannot be read: the inspection is not a JSON object\n',
    });
  });
});
