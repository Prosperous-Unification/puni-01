import { describe, expect, onTestFinished, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A directory that does not exist yet, in one removed when the running test ends. */
function createOutboxPath(): string {
  const parent = mkdtempSync(join(tmpdir(), 'puni-outbox-'));
  onTestFinished(() => {
    rmSync(parent, { recursive: true });
  });
  return join(parent, 'outbox');
}

const message = {
  to: 'ada@people.example',
  subject: 'Verify your address',
  text: 'Open http://auth.example.test/verify-email?token=abc\n\nto verify it.',
};

describe('[p10] the file outbox', () => {
  test('a sent message is one readable file in the outbox', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createFileOutbox } = await import('./file-outbox.repository');
    const directory = createOutboxPath();
    await createFileOutbox({ directory }).send(message);

    const files = readdirSync(directory);
    expect(files).toHaveLength(1);
    expect(files[0]).toEndWith('.eml');
    expect(readFileSync(join(directory, files[0] ?? ''), 'utf8')).toBe(
      `To: ${message.to}\nSubject: ${message.subject}\n\n${message.text}`,
    );
  });

  test('reads back every message, oldest first, and none where nothing was sent', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createFileOutbox, readFileOutbox } = await import('./file-outbox.repository');
    const directory = createOutboxPath();
    expect(await readFileOutbox(directory)).toEqual([]);
    const outbox = createFileOutbox({ directory });
    await outbox.send(message);
    await outbox.send({ ...message, subject: 'Reset your password' });

    const read = await readFileOutbox(directory);
    expect(read.map(({ to, subject, text }) => ({ to, subject, text }))).toEqual([
      message,
      { ...message, subject: 'Reset your password' },
    ]);
  });

  test('refuses a header with a line break, and writes nothing', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createFileOutbox } = await import('./file-outbox.repository');
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { PuniEmailHeaderBroken } = await import('./failures');
    const directory = createOutboxPath();
    const outbox = createFileOutbox({ directory });
    await rejects(
      outbox.send({ ...message, to: 'ada@people.example\nBcc: eve@evil.example' }),
      PuniEmailHeaderBroken,
    );
    await rejects(
      outbox.send({ ...message, subject: 'Hi\r\nBcc: eve@evil.example' }),
      PuniEmailHeaderBroken,
    );
    expect(existsSync(directory)).toBe(false);
  });
});

// Hosted qualification range fixture.
