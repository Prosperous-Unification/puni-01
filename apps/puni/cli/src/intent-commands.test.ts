import { describe, expect, test } from 'bun:test';
import { strictReplySchema } from '@puni-monorepo/shared-adapters';
import { intentReplies } from '@puni-monorepo/shared-intent';
import { openInProcessPuni } from './in-process.test-host';

/** Whether every object in `schema` is closed. */
function isClosed(schema: unknown): boolean {
  if (typeof schema !== 'object' || schema === null) return true;
  const open = Reflect.get(schema, 'type') === 'object';
  return (
    !(open && Reflect.get(schema, 'additionalProperties') !== false) &&
    Object.values(schema).every(isClosed)
  );
}

describe('the reply schemas of an intent', () => {
  test.each(Object.entries(intentReplies))(
    '%s is closed, and has a strict form with no union, pattern or range',
    (_, schema) => {
      const json = { ...schema.toJsonSchema({ dialect: null }) };
      expect(isClosed(json)).toBe(true);
      const strict = strictReplySchema(json);
      expect(strict).toHaveProperty('schema');
      expect(JSON.stringify(strict)).not.toMatch(/"(?:anyOf|oneOf|pattern|minimum|maximum)"/u);
    },
  );
});

test('navigator intent advance refuses an intent it cannot read, in process', async () => {
  const puni = openInProcessPuni();
  const run = await puni.run(['navigator', 'intent', 'advance', '--input', '{}'], '/');
  await puni.close();
  expect(run).toEqual({
    code: 2,
    stdout: '',
    stderr: 'error: the intent cannot be read: the intent is not a JSON object\n',
  });
});
