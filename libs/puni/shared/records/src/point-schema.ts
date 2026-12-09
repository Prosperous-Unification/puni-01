import { percentSchema, pointStatusNames, relationKindNames } from '@puni-monorepo/shared-points';
import { type, type Type } from 'arktype';
import { replyStampIdSchema, textSchemaText } from './document-parts';

const texts = type(textSchemaText).array();
const roundId = replyStampIdSchema;

/** How a version writes its scores. */
export interface PuniPointScale {
  readonly impact: Type<number>;
  readonly share: Type<number>;
}

/** `puni.plan/6`: an impact from 1 to 10, and chances and confidences from 0 to 1. */
export const tenthsAndShares: PuniPointScale = {
  impact: type('1 <= number.integer <= 10'),
  share: type('0 <= number <= 1'),
};

/** `puni.plan/7`: every score a percentage. */
export const percentages: PuniPointScale = { impact: percentSchema, share: percentSchema };

/** A relation a point holds to another: see `relationKinds` of `@puni-monorepo/shared-points`. */
const relation = type({
  '+': 'reject',
  kind: type.enumerated(...relationKindNames),
  to: textSchemaText,
  'option?': type(textSchemaText).or('undefined'),
  'toOption?': type(textSchemaText).or('undefined'),
  why: textSchemaText,
});

/** Unlike the plan's other parts, it ignores a key it does not declare, as it did when plans of this version were filed. */
export const pointOf = ({ impact, share }: PuniPointScale) =>
  type({
    id: /^f-[1-9]\d*$/u,
    kind: "'bug' | 'improvement' | 'decision' | 'question'",
    title: textSchemaText,
    criteria: texts,
    evidence: texts,
    options: type({
      '+': 'reject',
      id: textSchemaText,
      text: textSchemaText,
      consequences: textSchemaText,
      effect: "'change' | 'none'",
      reversible: 'boolean',
    }).array(),
    'impact?': impact.or('undefined'),
    'rationale?': 'string | undefined',
    'forecast?': type({ '+': 'reject', option: textSchemaText, chance: share })
      .array()
      .or('undefined'),
    'recommended?': 'string | undefined',
    'confidence?': share.or('undefined'),
    'reopened?': 'string | undefined',
    'verification?': type({
      '+': 'reject',
      holds: 'boolean',
      evidence: textSchemaText,
      draft: textSchemaText,
    }).or('undefined'),
    'assumes?': type({ '+': 'reject', point: textSchemaText, option: textSchemaText })
      .array()
      .or('undefined'),
    'history?': type({
      '+': 'reject',
      impact,
      forecast: type({ '+': 'reject', option: textSchemaText, chance: share }).array(),
    })
      .array()
      .or('undefined'),
    'reopenedBy?': 'string | undefined',
    'relations?': relation.array().or('undefined'),
    status: type.enumerated(...pointStatusNames),
    'addedIn?': type(roundId).or('undefined'),
    'draftChanges?': texts.or('undefined'),
    'resolution?': type({
      '+': 'reject',
      outcome: "'chosen' | 'other' | 'dismissed' | 'deferred' | 'noted'",
      'option?': 'string | undefined',
      'text?': 'string | undefined',
      effect: "'change' | 'none'",
      'undo?': 'true | undefined',
      'removed?': texts.or('undefined'),
      'replaces?': texts.or('undefined'),
      reason: textSchemaText,
      by: "'owner' | 'rule' | 'delegate'",
      'round?': type(roundId).or('undefined'),
    }).or('undefined'),
  });
