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
  /** What the two ends of the impact scale mean, in words. */
  impact: { '+': 'reject', lowest: 'string > 0', highest: 'string > 0' },
  /** How many questions a round asks. */
  questions: { '+': 'reject', min: countFromOneSchemaText, max: countFromOneSchemaText },
  /** How many options a question has. */
  options: { '+': 'reject', min: 'number.integer >= 2', max: countFromOneSchemaText },
  minRounds: countFromOneSchemaText,
  maxRounds: countFromOneSchemaText,
  /** The confidence in the direction at which the rounds end. */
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
    /** How many questions the mode `top` suggests to answer next. */
    top: countFromOneSchemaText,
    order: "'impact-then-confidence' | 'loss'",
    /** How many questions that are not suggested are asked all the same. */
    audit: 'number.integer >= 0',
    /** The share of invalidated impact above which the rounds start again. */
    reopenAt: shareSchemaText,
  },
  /** How often publishing tries again when the remote has moved. */
  publish: { '+': 'reject', retries: 'number.integer >= 0' },
});

/**
 * The part of {@link PuniInspectSettings} that says how an inspection ends, which must be read from every
 * inspection that was filed: any other key may be there, or not.
 */
export const outcomeSettingsSchema = arktype({
  acceptance: acceptanceModeSchemaText,
  reconcile: 'boolean',
  threshold: shareSchemaText,
  stop: { blocker: { impact: impactSchemaText, p: shareSchemaText } },
  interview: { mode: "'all' | 'top' | 'none'" },
});

/** The settings {@link outcomeSettingsSchema} reads. */
export type PuniOutcomeSettings = typeof outcomeSettingsSchema.infer;

/** Whether nobody is asked anything, not even to finish: an agent then decides. */
export function nobodyIsAsked({ interview, acceptance }: PuniOutcomeSettings): boolean {
  return interview.mode === 'none' && acceptance === 'waived';
}

/** What an inspection can be told: how it asks, when it stops and whom it interviews. */
export type PuniInspectSettings = typeof schema.infer;

/** The settings of `inspect`. */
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
