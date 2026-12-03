import { parseJson } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { FileSystem } from '@puni-monorepo/shared-ports';
import { CallRefused } from '@puni-monorepo/shared-service';
import { type } from 'arktype';
import { type AnswerEntry, answerEntry } from './answer-entries';
import type { AnswersFiles } from './contract';
import { AnswersFileUnusable } from './failures';

/** What the answers files need of the host. */
export interface AnswersFileRequirements {
  readonly fileSystem: FileSystem;
}

/** The entry `line` holds. */
function readEntry(path: string, line: string, number: number): AnswerEntry {
  const refuse = (reason: string): never => {
    throw new AnswersFileUnusable({
      details: { path, reason: `line ${String(number)} ${reason}` },
    });
  };
  const parsed = parseJson(line);
  if ('problem' in parsed) return refuse(parsed.problem);
  const entry = answerEntry(parsed.value);
  return entry instanceof type.errors ? refuse(`is no entry: ${entry.summary}`) : entry;
}

/**
 * The answers files on the host's file system. A line is whole once its newline is written: one
 * without was cut short before the owner was told it was taken, so it is left out, and dropped
 * before the next line is added. An update holds the lock `<path>.lock`.
 */
export function createAnswersFiles({ fileSystem }: AnswersFileRequirements): AnswersFiles {
  const wholeLines = (path: string) => {
    if (fileSystem.stat(path, 'follow') === 'absent') return { text: '', isWhole: true };
    const text = fileSystem.readText(path);
    const whole = text.slice(0, text.lastIndexOf('\n') + 1);
    return { text: whole, isWhole: whole === text };
  };
  const attempt = <Value>(path: string, work: () => Value): Value => {
    try {
      return work();
    } catch (cause) {
      if (cause instanceof AnswersFileUnusable || cause instanceof CallRefused) throw cause;
      throw new AnswersFileUnusable({ details: { path, reason: describeCause(cause) }, cause });
    }
  };
  const entriesOf = (path: string) =>
    wholeLines(path)
      .text.split('\n')
      .slice(0, -1)
      .map((line, index) => readEntry(path, line, index + 1));
  return {
    read: (path) => attempt(path, () => entriesOf(path)),
    update: (path, work) =>
      attempt(path, () =>
        fileSystem.withLock(`${path}.lock`, () => {
          const add = (entry: AnswerEntry) => {
            const { text, isWhole } = wholeLines(path);
            if (!isWhole) fileSystem.write(path, text);
            fileSystem.append(path, `${JSON.stringify(entry)}\n`);
          };
          return work(entriesOf(path), add);
        }),
      ),
  };
}
