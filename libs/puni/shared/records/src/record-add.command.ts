import { constant, object, option, optional, string, text } from '@optique/core';
import type { Command } from '@puni-monorepo/shared-command';
import type { Env } from '@puni-monorepo/shared-service';
import type { RecordAddLeaf, RecordAddRequest, RecordAddService } from './contract';

/** What a body made without a body file holds, for the `--body-file` help. */
function describeDefaultBody(sections: readonly string[]): string {
  if (sections.length === 0) return 'a heading of the title';
  const named =
    sections.length === 1 ? sections : [sections.slice(0, -1).join(', '), sections.at(-1)];
  return `a heading of the title, then empty ${named.join(' and ')} sections`;
}

/**
 * `add --title TEXT --topics LIST --summary TEXT [--body-file PATH] [--supersedes PATH]`: one
 * record of `leaf` to file, yielding a request of kind `leaf.request`.
 */
export function recordAddParser<Kind extends string>(leaf: RecordAddLeaf<Kind>) {
  return object({
    kind: constant(leaf.request),
    title: option('--title', string({ metavar: 'TEXT' }), {
      description: [text(`The ${leaf.noun}'s title, on one line; its file name is made from it.`)],
    }),
    topics: option('--topics', string({ metavar: 'LIST' }), {
      description: [text('One to five comma-separated topics, such as ops,k3s.')],
    }),
    summary: option('--summary', string({ metavar: 'TEXT' }), {
      description: [text(`${leaf.summarises}, on one line, at most 30 words.`)],
    }),
    bodyFile: optional(
      option('--body-file', string({ metavar: 'PATH' }), {
        description: [
          text(
            `The file holding the ${leaf.noun}'s body (default: ${describeDefaultBody(leaf.sections)}).`,
          ),
        ],
      }),
    ),
    supersedes: optional(
      option('--supersedes', string({ metavar: 'PATH' }), {
        description: [
          text(
            `The records-repository path of the record this ${leaf.noun} replaces; that record gains superseded-by.`,
          ),
        ],
      }),
    ),
  });
}

/**
 * The `add` command of one leaf, over that leaf's {@link RecordAddService} and the call's env:
 * it files the record in the records repository, prints the new record's path
 * relative to that repository and returns 0; it commits nothing. A refused value, title, existing
 * record, body file or superseded record prints one `error: ` line and returns 2; a defective
 * repository or an unreadable body file one `error: ` line and 1.
 */
export function createRecordAddCommand<Kind extends string>(
  service: RecordAddService,
  env: Env,
): Command<RecordAddRequest<Kind>> {
  return {
    async run({ title, topics, summary, bodyFile, supersedes }, io) {
      const { output } = await service.run({
        input: { title, topics, summary, bodyFile, supersedes },
        env,
      });
      switch (output.kind) {
        case 'filed':
          io.stdout(`${output.path}\n`);
          return 0;
        case 'refused':
          io.stderr(`error: ${output.reason}\n`);
          return 2;
        case 'defective':
          io.stderr(`error: ${output.reason}\n`);
          return 1;
      }
    },
  };
}
