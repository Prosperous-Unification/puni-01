import { puniExitCodes } from '@puni-monorepo/shared-command';
import { constant, message, object, option, string } from '@optique/core';
import { percentText } from '@puni-monorepo/shared-points';
import type { PuniReviewCommandBindings } from './contract';

export const reviewFileParser = object({
  kind: constant('burokrat review file'),
  state: option('--state', string({ metavar: 'FILE' }), {
    description: message`Read the completed review journal at this path.`,
  }),
  title: option('--title', string({ metavar: 'TEXT' }), {
    description: message`Name the review record.`,
  }),
  topics: option('--topics', string({ metavar: 'LIST' }), {
    description: message`Give the record comma-separated topics.`,
  }),
  summary: option('--summary', string({ metavar: 'TEXT' }), {
    description: message`Summarize the review on one line.`,
  }),
});

export const reviewFileCommandBinding: PuniReviewCommandBindings['burokrat review file'] = {
  input: ({ state, title, topics, summary }) => ({ state, title, topics, summary }),
  print({ path, findings }, io) {
    const lines = findings.map(
      ({ id, impact, title }) => `${percentText(impact)} ${id} ${title.replace(/\s+/gu, ' ')}`,
    );
    io.stdout(`${[path, ...(lines.length === 0 ? ['No findings.'] : lines)].join('\n')}\n`);
    return puniExitCodes.done.code;
  },
};
