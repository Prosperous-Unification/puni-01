import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errnoOf } from '@puni-monorepo/shared-failures';
import type { PuniEmailMessage, PuniEmailSender } from '@puni-monorepo/user-platform-ports';
import { PuniEmailHeaderBroken } from './failures';

const extension = '.eml';
const lineBreak = /[\r\n]/u;

export interface PuniOutboxMessage extends PuniEmailMessage {
  readonly file: string;
}

function textOf({ to, subject, text }: PuniEmailMessage): string {
  for (const [header, value] of [
    ['To', to],
    ['Subject', subject],
  ] as const) {
    if (lineBreak.test(value)) throw new PuniEmailHeaderBroken({ details: { header } });
  }
  return `To: ${to}\nSubject: ${subject}\n\n${text}`;
}

function messageOf(file: string, written: string): PuniOutboxMessage {
  const [head = '', ...body] = written.split('\n\n');
  const headers = new Map(
    head.split('\n').map((line) => {
      const [name = '', ...value] = line.split(': ');
      return [name, value.join(': ')];
    }),
  );
  return {
    file,
    to: headers.get('To') ?? '',
    subject: headers.get('Subject') ?? '',
    text: body.join('\n\n'),
  };
}

/**
 * Sends mail as a file of `directory` each, which it makes where it is missing: the mail of
 * development and of tests, which nothing delivers. A file appears whole, by a rename, and its name
 * sorts after those sent before it by this process.
 */
export function createFileOutbox({ directory }: { readonly directory: string }): PuniEmailSender {
  let sent = 0;
  return {
    async send(message) {
      const text = textOf(message);
      await mkdir(directory, { recursive: true });
      sent += 1;
      const name = `${new Date().toISOString()}-${String(sent).padStart(8, '0')}-${randomUUID()}`;
      const writing = join(directory, `${name}.writing`);
      await writeFile(writing, text);
      await rename(writing, join(directory, `${name}${extension}`));
    },
  };
}

/** Every message of the outbox, oldest first; none where nothing was ever sent there. */
export async function readFileOutbox(directory: string): Promise<readonly PuniOutboxMessage[]> {
  let files: string[];
  try {
    files = await readdir(directory);
  } catch (cause) {
    if (errnoOf(cause) === 'ENOENT') return [];
    throw cause;
  }
  const messages = files.filter((file) => file.endsWith(extension)).sort();
  return Promise.all(
    messages.map(async (file) => messageOf(file, await readFile(join(directory, file), 'utf8'))),
  );
}
