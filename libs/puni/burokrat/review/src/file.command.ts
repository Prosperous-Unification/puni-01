import { constant, message, object, option, string } from '@optique/core';
import type { PuniReviewCommandBindings } from './contract';

/** `file --state FILE --title TEXT --topics LIST --summary TEXT`: file the reviewed result. */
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

/** Files the review, printing its path and findings by descending impact. */
export const reviewFileCommandBinding: PuniReviewCommandBindings['burokrat review file'] = {
  input: ({ state, title, topics, summary }) => ({ state, title, topics, summary }),
  print({ path, findings }, io) {
    const lines = findings.map(
      ({ id, impact, title }) => `${String(impact)}/10 ${id} ${title.replace(/\s+/gu, ' ')}`,
    );
    io.stdout(`${[path, ...(lines.length === 0 ? ['No findings.'] : lines)].join('\n')}\n`);
    return 0;
  },
};
