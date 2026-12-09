import { type } from 'arktype';
import { isCalendarDate } from './record-values';
import { slugPattern } from './records-schema';
import { textSchemaText } from './document-parts';

/**
 * The data block of an idea: the day it is due, when it is relevant again or is checked and
 * maybe dropped, and each condition under which it is a go, by an id a plan can name.
 */
export const ideaDataSchema = type({
  '+': 'reject',
  schema: "'puni.idea/1'",
  due: type('string').narrow((text, context) =>
    isCalendarDate(text) ? true : context.mustBe('a YYYY-MM-DD calendar date'),
  ),
  conditions: type({ '+': 'reject', id: type(slugPattern), text: textSchemaText })
    .array()
    .atLeastLength(1)
    .narrow((conditions, context) =>
      new Set(conditions.map(({ id }) => id)).size === conditions.length
        ? true
        : context.mustBe('conditions with distinct ids'),
    ),
});

export type PuniIdeaData = typeof ideaDataSchema.infer;

/** The data block `puni navigator idea add` writes, its conditions numbered c1, c2 and on. */
export function formatIdeaData(due: string, conditions: readonly string[]): string {
  const document: PuniIdeaData = {
    schema: 'puni.idea/1',
    due,
    conditions: conditions.map((text, index) => ({
      id: `c${String(index + 1)}`,
      text: text.trim(),
    })),
  };
  return ['```json puni-data', JSON.stringify(document, undefined, 2), '```'].join('\n');
}
