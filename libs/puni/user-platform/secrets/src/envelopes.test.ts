import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

const column = 'account.idToken';
const plain = 'hunter2 — ключ';

async function openEnvelopes(key = randomBytes(32).toString('base64')) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createSecretEnvelopes } = await import('./envelopes.repository');
  const now = new Date('2030-01-01T00:00:00Z');
  return createSecretEnvelopes({
    secretStore: {
      get: () => Promise.resolve({ value: key, version: 3, lease: { id: 'a', expiresAt: now } }),
    },
    clock: { now: () => now },
    secretSettings: { columnKeyPath: 'auth/column-key' },
  });
}

describe('[p10] the envelope of a secret', () => {
  test('names its key, holds no plain text, differs each time and opens to what was sealed', async () => {
    const envelopes = await openEnvelopes();
    const sealed = await envelopes.seal(plain, column);
    const base64 = expect.stringMatching(/^[\w+/]+=*$/u) as unknown;
    expect(JSON.parse(sealed)).toEqual({
      ciphertext: base64,
      wrappedKey: base64,
      keyRef: 'auth/column-key',
      keyVersion: 3,
    });
    const again = await envelopes.seal(plain, column);
    expect(JSON.parse(again)).not.toMatchObject({
      ciphertext: (JSON.parse(sealed) as { ciphertext: string }).ciphertext,
    });
    expect(await envelopes.open(sealed, column)).toBe(plain);
    expect(await envelopes.open(await envelopes.seal('', column), column)).toBe('');
  });

  test('opens for no other column, under no other key and not once changed', async () => {
    const envelopes = await openEnvelopes();
    const sealed = await envelopes.seal(plain, column);
    const refusal = /account\.\w+ cannot be decrypted.* version 3 of the key auth\/column-key/u;
    await rejects(envelopes.open(sealed, 'account.accessToken'), refusal);
    await rejects((await openEnvelopes()).open(sealed, column), refusal);
    const fields = JSON.parse(sealed) as { ciphertext: string; wrappedKey: string };
    for (const field of ['ciphertext', 'wrappedKey'] as const) {
      const bytes = Buffer.from(fields[field], 'base64');
      bytes.writeUInt8(bytes.readUInt8(20) ^ 1, 20);
      const changed = JSON.stringify({ ...fields, [field]: bytes.toString('base64') });
      await rejects(envelopes.open(changed, column), refusal);
    }
  });

  test.each([
    ['text as it was given', plain],
    ['JSON of another shape', JSON.stringify({ ciphertext: plain })],
  ])('is not %s, which is refused and not repeated', async (_name, stored) => {
    await rejects(
      (await openEnvelopes()).open(stored, column),
      ({ message }: Error) => message.includes(column) && !message.includes('hunter2'),
    );
  });

  test.each(['hunter2', randomBytes(16).toString('base64'), randomBytes(33).toString('base64')])(
    'needs a key of 32 bytes, and a refused one is named by its path alone',
    async (key) => {
      await rejects(
        (await openEnvelopes(key)).seal(plain, column),
        ({ message }: Error) => message.includes('auth/column-key') && !message.includes(key),
      );
    },
  );
});

// Hosted qualification range fixture.
