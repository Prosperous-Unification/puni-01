import { choice, constant, object, option, optional, string, text } from '@optique/core';
import type { PuniCommandBinding } from '@puni-monorepo/shared-command';
import type {
  PuniRecordAddInput,
  PuniRecordAddCommandDefinition,
  PuniRecordAddRequest,
  PuniRecordFiled,
} from './contract';
import { firstStatuses, recordStatuses, supersedesListEpoch } from './records-schema';

/** What a body made without a body file holds, for the `--body-file` help. */
function describeDefaultBody(sections: readonly string[]): string {
  if (sections.length === 0) return 'a heading of the title';
  const named =
    sections.length === 1 ? sections : [sections.slice(0, -1).join(', '), sections.at(-1)];
  return `a heading of the title, then empty ${named.join(' and ')} sections`;
}

/**
 * `add --title TEXT --topics LIST --summary TEXT [--body-file PATH] [--status STATUS] [--supersedes PATH]`: one
 * record of `addCommand` to file, yielding a request of kind `addCommand.request`.
 */
export function recordAddParser<Kind extends string>(
  addCommand: PuniRecordAddCommandDefinition<Kind>,
) {
  return object({
    kind: constant(addCommand.request),
    title: option('--title', string({ metavar: 'TEXT' }), {
      description: [
        text(`The ${addCommand.noun}'s title, on one line; its file name is made from it.`),
      ],
    }),
    topics: option('--topics', string({ metavar: 'LIST' }), {
      description: [text('One to five comma-separated topics, such as ops,k3s.')],
    }),
    summary: option('--summary', string({ metavar: 'TEXT' }), {
      description: [text(`${addCommand.summarises}, on one line, at most 30 words.`)],
    }),
    bodyFile: optional(
      option('--body-file', string({ metavar: 'PATH' }), {
        description: [
          text(
            `The file holding the ${addCommand.noun}'s body (default: ${describeDefaultBody(addCommand.sections)}).`,
          ),
        ],
      }),
    ),
    status: optional(
      option('--status', choice(recordStatuses, { metavar: 'STATUS' }), {
        description: [
          text(
            `The ${addCommand.noun}'s status and directory (default: ${firstStatuses[addCommand.kind]}).`,
          ),
        ],
      }),
    ),
    supersedes: optional(
      option('--supersedes', string({ metavar: 'PATH' }), {
        description: [
          text(
            `The records-repository path of the record this ${addCommand.noun} replaces, or from rules epoch ${String(supersedesListEpoch)} of several, comma-separated; each gains superseded-by.`,
          ),
        ],
      }),
    ),
  });
}

/**
 * The `add` command every records group shares: its service files the record in the records repository and
 * commits nothing; this prints the new record's path relative to that repository and returns 0.
 */
export const recordAddCommandBinding: PuniCommandBinding<
  PuniRecordAddRequest<string>,
  PuniRecordAddInput,
  PuniRecordFiled
> = {
  input: ({ title, topics, summary, bodyFile, supersedes, status }) => ({
    title,
    topics,
    summary,
    bodyFile,
    supersedes,
    status,
  }),
  print({ path }, io) {
    io.stdout(`${path}\n`);
    return 0;
  },
};
