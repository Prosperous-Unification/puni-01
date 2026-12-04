import { isRecord } from '@puni-monorepo/shared-checkout';
import {
  digestOfDraft,
  readDraftedSettings,
  unsettledEnding,
} from '@puni-monorepo/shared-drafting';
import {
  type PlanSettings,
  planSettings,
  type ResolvedSettings,
} from '@puni-monorepo/shared-planning';
import { findReply, type Point, type PointProgress } from '@puni-monorepo/shared-points';
import {
  type IntentDocument,
  judgeIntentDocument,
  judgePlanDocument,
  type PlanDocument,
  type PlanDraft,
  type RecordRef,
} from '@puni-monorepo/shared-records';
import { type } from 'arktype';
import { PlanStartInvalid } from './failures';

/** Where each reply may lead. `file` ends the run's replies; none comes from there. */
export const planTargets = {
  draft: ['find', 'verify', 'review', 'file'],
  find: ['find', 'merge', 'score', 'review', 'file'],
  merge: ['find', 'score'],
  score: ['draft', 'review', 'file'],
  verify: ['draft', 'review', 'file'],
  review: ['draft', 'review', 'file'],
} as const;

/** A node that takes a reply. */
export type PlanNode = keyof typeof planTargets;

/** Where a reply can lead. */
export type PlanTarget = PlanNode | 'file';

const work = type({
  '+': 'reject',
  next: "'draft' | 'find' | 'merge' | 'score' | 'verify' | 'review' | 'file'",
  candidates: findReply.get('candidates'),
  added: type('number.integer >= 0').array(),
  passes: 'number.integer >= 0',
});
const items = type({
  '+': 'reject',
  ref: { '+': 'reject', path: 'string > 0', digest: 'string > 0' },
  numbers: 'string[]',
}).array();

/** The node the next reply comes from, and how far the stress test is, beside its points. */
export interface PlanWork extends Omit<PointProgress, 'points'> {
  readonly next: PlanTarget;
}

/** An intent that is in force. */
export type AcceptedIntent = Extract<IntentDocument, { readonly outcome: 'accepted' }>;

/** The work items of a plan that is replaced and holds data. */
export interface PredecessorItems {
  readonly ref: RecordRef;
  readonly numbers: readonly string[];
}

/**
 * A plan while it runs: at every step the whole document its record would hold, the intent it
 * delivers, the items of the plans it replaces, and its work. Until it is settled its outcome is
 * `abandoned`: that is how it would end now.
 */
export interface Plan {
  readonly document: PlanDocument;
  readonly intent: AcceptedIntent;
  readonly predecessors: readonly PredecessorItems[];
  readonly work: PlanWork;
}

/** The digest of `draft` alone, which a verification names. */
export function draftDigest(draft: PlanDraft): string {
  return digestOfDraft(draft);
}

/** The digest of `draft` and `points` together, which a review names. */
export function reviewDigest(draft: PlanDraft, points: readonly Point[]): string {
  return digestOfDraft([draft, points]);
}

/** The points of `stress`, none where it is off. */
export function pointsOf(stress: PlanDocument['stress']): readonly Point[] {
  return stress === 'off' ? [] : stress.points;
}

/** The ending of a run that is not settled, over the draft it has so far. */
export function unsettled(draft?: PlanDraft) {
  return { ...unsettledEnding, ...(draft === undefined ? {} : { plan: draft }) };
}

/** What a run starts from. */
export interface PlanStart extends Pick<PlanDocument, 'revision'> {
  readonly run: { readonly id: string; readonly startedAt: string };
  /** The intent, and its record. */
  readonly intent: { readonly ref: RecordRef; readonly document: IntentDocument };
  /** Each plan the intent replaces, with its data where it holds any. */
  readonly predecessors: readonly {
    readonly ref: RecordRef;
    readonly document?: PlanDocument | undefined;
  }[];
  readonly settings: ResolvedSettings<PlanSettings>;
}

const keyOf = ({ path, digest }: RecordRef): string => `${digest} ${path}`;

/** Whether `left` and `right` are the same records, each once. */
function areSame(left: readonly RecordRef[], right: readonly RecordRef[]): boolean {
  const [one, other] = [left, right].map((refs) => refs.map(keyOf).sort().join('\n'));
  return one === other && new Set(left.map(keyOf)).size === left.length;
}

/**
 * The plan of a run that has had no reply. Whether the records are current is the caller's to judge.
 *
 * @throws PlanStartInvalid when the intent is not accepted, or `predecessors` is not what it replaces.
 */
export function startPlan({ revision, run, intent, predecessors, settings }: PlanStart): Plan {
  const { ref, document: source } = intent;
  if (source.outcome !== 'accepted') {
    throw new PlanStartInvalid({ details: { reason: `its intent is ${source.outcome}` } });
  }
  const given = predecessors.map((plan) => plan.ref);
  if (!areSame(given, source.replaces)) {
    const reason = 'the plans given are not those its intent replaces';
    throw new PlanStartInvalid({ details: { reason } });
  }
  const document: PlanDocument = {
    schema: 'puni.plan/1',
    revision,
    run: { ...run, endedAt: run.startedAt },
    derivedFrom: ref,
    replaces: source.replaces,
    unchecked: predecessors.flatMap((plan) => (plan.document === undefined ? [plan.ref] : [])),
    settings,
    rounds: [],
    reviews: [],
    stress: settings.values.stress.enabled === false ? 'off' : { points: [] },
    ...unsettled(),
  };
  return {
    document,
    intent: source,
    predecessors: predecessors.flatMap(({ ref: from, document: held }) =>
      held === undefined
        ? []
        : [{ ref: from, numbers: (held.plan?.workItems ?? []).map(({ number }) => number) }],
    ),
    work: { next: 'draft', candidates: [], added: [], passes: 0 },
  };
}

/** Why `document` takes no reply of `next`, or `undefined`. */
function misplaced(document: PlanDocument, next: PlanTarget): string | undefined {
  if (next === 'file') return undefined;
  if (document.outcome !== 'abandoned') {
    return `it is ${document.outcome}, so it takes no reply of ${next}`;
  }
  if (next === 'draft') return undefined;
  if (document.plan === undefined) return `its next is ${next} and it has no draft`;
  return document.stress === 'off' && next !== 'review'
    ? `its next is ${next} and its stress test is off`
    : undefined;
}

/** The plan `value` is, with its settings, or why it is none. */
export function readPlan(
  value: unknown,
):
  | { readonly plan: Plan; readonly settings: ResolvedSettings<PlanSettings> }
  | { readonly problem: string } {
  if (!isRecord(value)) return { problem: 'the plan is not a JSON object' };
  const kept = work(value['work']);
  if (kept instanceof type.errors) return { problem: `its work: ${kept.summary}` };
  const read = judgePlanDocument(value['document']);
  if ('problem' in read) return { problem: `its document: ${read.problem}` };
  const { document } = read;
  const problem = misplaced(document, kept.next);
  if (problem !== undefined) return { problem };
  const source = judgeIntentDocument(value['intent']);
  if ('problem' in source) return { problem: `its intent: ${source.problem}` };
  const { document: intent } = source;
  if (intent.outcome !== 'accepted') return { problem: `its intent is ${intent.outcome}` };
  const predecessors = items(value['predecessors']);
  if (predecessors instanceof type.errors) {
    return { problem: `its predecessors: ${predecessors.summary}` };
  }
  const known = [...predecessors.map(({ ref }) => ref), ...document.unchecked];
  if (!areSame(known, document.replaces)) {
    return { problem: 'its predecessors are not the plans it replaces' };
  }
  const stored = readDraftedSettings(planSettings, document.settings);
  if ('problem' in stored) return { problem: `its settings: ${stored.problem}` };
  const { settings } = stored;
  if ((settings.values.stress.enabled !== false) === (document.stress === 'off')) {
    return { problem: 'its stress test is not on or off as its settings say' };
  }
  return { plan: { document, intent, predecessors, work: kept }, settings };
}
