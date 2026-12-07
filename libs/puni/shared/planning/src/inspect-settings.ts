import { type as arktype } from 'arktype';
import {
  countFromOneSchemaText,
  impactSchemaText,
  shareSchemaText,
} from '@puni-monorepo/shared-points';
import {
  acceptanceModeSchemaText,
  judgeOrder,
  type PuniPlanningSettingsDefinition,
} from './settings-definition';

const schema = arktype({
  '+': 'reject',
  acceptance: acceptanceModeSchemaText,
  /** The inspection decides which current plans belong together. */
  reconcile: 'boolean',
  impact: { '+': 'reject', lowest: 'string > 0', highest: 'string > 0' },
  questions: { '+': 'reject', min: countFromOneSchemaText, max: countFromOneSchemaText },
  options: { '+': 'reject', min: 'number.integer >= 2', max: countFromOneSchemaText },
  minRounds: countFromOneSchemaText,
  maxRounds: countFromOneSchemaText,
  threshold: shareSchemaText,
  stop: {
    '+': 'reject',
    /** A question of at least this impact whose recommendation is less likely than `p` blocks. */
    blocker: { '+': 'reject', impact: impactSchemaText, p: shareSchemaText },
    /** A saturated round ends the rounds when its share of new impact is below this. */
    saturation: shareSchemaText,
    /** Ends the rounds when confidence is `below` after the round `afterRound`; `null` is off. */
    gate: arktype({ '+': 'reject', below: shareSchemaText, afterRound: countFromOneSchemaText }).or(
      'null',
    ),
  },
  /** Confidence that moves less than `delta` for this many rounds ends them. */
  plateau: { '+': 'reject', delta: shareSchemaText, rounds: countFromOneSchemaText },
  interview: {
    '+': 'reject',
    mode: "'all' | 'top' | 'none'",
    top: countFromOneSchemaText,
    order: "'impact-then-confidence' | 'loss'",
    audit: 'number.integer >= 0',
    /** The share of invalidated impact above which the rounds start again. */
    reopenAt: shareSchemaText,
  },
  publish: { '+': 'reject', retries: 'number.integer >= 0' },
});

/** Read from every filed inspection: any other key may be there, or not. */
export const outcomeSettingsSchema = arktype({
  acceptance: acceptanceModeSchemaText,
  reconcile: 'boolean',
  threshold: shareSchemaText,
  stop: { blocker: { impact: impactSchemaText, p: shareSchemaText } },
  interview: { mode: "'all' | 'top' | 'none'" },
});

export type PuniOutcomeSettings = typeof outcomeSettingsSchema.infer;

export function nobodyIsAsked({ interview, acceptance }: PuniOutcomeSettings): boolean {
  return interview.mode === 'none' && acceptance === 'waived';
}

export type PuniInspectSettings = typeof schema.infer;

export const inspectSettings: PuniPlanningSettingsDefinition<PuniInspectSettings> = {
  workflow: 'inspect',
  schema,
  defaults: {
    acceptance: 'owner',
    reconcile: false,
    impact: {
      lowest: 'a wrong answer costs almost nothing',
      highest: 'a wrong answer makes the work worthless',
    },
    questions: { min: 5, max: 10 },
    options: { min: 2, max: 5 },
    minRounds: 2,
    maxRounds: 5,
    threshold: 0.85,
    stop: { blocker: { impact: 8, p: 0.5 }, saturation: 0.05, gate: null },
    plateau: { delta: 0.02, rounds: 2 },
    interview: {
      mode: 'all',
      top: 5,
      order: 'impact-then-confidence',
      audit: 1,
      reopenAt: 0.2,
    },
    publish: { retries: 5 },
  },
  quick: {
    questions: { min: 1, max: 3 },
    minRounds: 1,
    maxRounds: 1,
    interview: { mode: 'top', top: 3, audit: 0 },
  },
  judgeSettings: ({
    questions,
    options,
    minRounds,
    maxRounds,
    threshold,
    stop: { gate },
    reconcile,
    interview,
  }) => [
    ...(reconcile && interview.mode === 'none'
      ? [
          'reconcile is true and interview.mode is none, so nobody could say which plans belong together',
        ]
      : []),
    ...judgeOrder(['questions.min', questions.min], ['questions.max', questions.max]),
    ...judgeOrder(['options.min', options.min], ['options.max', options.max]),
    ...judgeOrder(['minRounds', minRounds], ['maxRounds', maxRounds]),
    ...(gate === null || gate.below < threshold
      ? []
      : [
          `stop.gate.below is ${String(gate.below)}, not below threshold, which is ${String(threshold)}`,
        ]),
  ],
};
