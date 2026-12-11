import { type } from 'arktype';
import { isCalendarDate } from './record-values';
import { slugPattern } from './records-schema';
import { textSchemaText } from './document-parts';

const conditionsSchema = type({ '+': 'reject', id: type(slugPattern), text: textSchemaText })
  .array()
  .atLeastLength(1)
  .narrow((conditions, context) =>
    new Set(conditions.map(({ id }) => id)).size === conditions.length
      ? true
      : context.mustBe('conditions with distinct ids'),
  );

const dueSchema = type('string').narrow((text, context) =>
  isCalendarDate(text) ? true : context.mustBe('a YYYY-MM-DD calendar date'),
);

export const ideaDataV1Schema = type({
  '+': 'reject',
  schema: "'puni.idea/1'",
  due: dueSchema,
  conditions: conditionsSchema,
});

/** An idea's data: its author's words verbatim, its due day, and its go conditions by id. */
export const ideaDataSchema = type({
  '+': 'reject',
  schema: "'puni.idea/2'",
  asked: textSchemaText,
  due: dueSchema,
  conditions: conditionsSchema,
});

export type PuniIdeaData = typeof ideaDataSchema.infer | typeof ideaDataV1Schema.infer;

/** The data block `puni navigator idea add` writes, its conditions numbered c1, c2 and on. */
export function formatIdeaData(asked: string, due: string, conditions: readonly string[]): string {
  const document: typeof ideaDataSchema.infer = {
    schema: 'puni.idea/2',
    asked,
    due,
    conditions: conditions.map((text, index) => ({
      id: `c${String(index + 1)}`,
      text: text.trim(),
    })),
  };
  return ['```json puni-data', JSON.stringify(document, undefined, 2), '```'].join('\n');
}
