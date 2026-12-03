import { isRecord } from '@puni-monorepo/shared-checkout';
import { readDraftedSettings, unsettledEnding } from '@puni-monorepo/shared-drafting';
import {
  type IntentSettings,
  intentSettings,
  type ResolvedSettings,
} from '@puni-monorepo/shared-planning';
import {
  type InspectionDocument,
  type IntentDocument,
  type IntentDraft,
  judgeIntentDocument,
  type RecordRef,
} from '@puni-monorepo/shared-records';
import { type } from 'arktype';
import { basisOf } from './basis';

/** Where each reply may lead. `file` ends the run's replies; none comes from there. */
export const intentTargets = {
  draft: ['review', 'file'],
  review: ['draft', 'file'],
} as const;

/** A node that takes a reply. */
export type IntentNode = keyof typeof intentTargets;

/** Where a reply can lead. */
export type IntentTarget = IntentNode | 'file';

const work = type({ '+': 'reject', next: "'draft' | 'review' | 'file'", 'group?': 'string > 0' });

/**
 * An intent while it runs: at every step the whole document its record would hold, the node the next
 * reply comes from, and the id of the group of plans it replaces, where its inspection groups them. Until it is settled its outcome is `abandoned`: that is how it would end now.
 */
export interface Intent {
  readonly document: IntentDocument;
  readonly work: { readonly next: IntentTarget; readonly group?: string };
}

/** The ending of a run that is not settled, over the draft it has so far. */
export function unsettled(draft?: IntentDraft) {
  return { ...unsettledEnding, ...(draft === undefined ? {} : { intent: draft }) };
}

/** What a run starts from. */
export interface IntentStart extends Pick<IntentDocument, 'revision' | 'replaces'> {
  readonly run: { readonly id: string; readonly startedAt: string };
  /** The inspection, and its record. */
  readonly inspection: { readonly ref: RecordRef; readonly document: InspectionDocument };
  readonly settings: ResolvedSettings<IntentSettings>;
  /** The id of the group the plans it replaces are in. */
  readonly group?: string | undefined;
}

/**
 * The intent of a run that has had no reply. Whether the inspection is one to build on is the
 * caller's to judge.
 *
 * @throws BasisIncomplete when the inspection lacks an answer or an option it names.
 */
export function startIntent({
  revision,
  run,
  inspection: { ref, document: inspection },
  replaces,
  settings,
  group,
}: IntentStart): Intent {
  const document: IntentDocument = {
    schema: 'puni.intent/1',
    revision,
    run: { ...run, endedAt: run.startedAt },
    derivedFrom: ref,
    replaces,
    goal: inspection.goal,
    direction: inspection.direction,
    basis: basisOf(inspection),
    settings,
    rounds: [],
    reviews: [],
    ...unsettled(),
  };
  return { document, work: { next: 'draft', ...(group === undefined ? {} : { group }) } };
}

/** The intent `value` is, with its settings, or why it is none. */
export function readIntent(
  value: unknown,
):
  | { readonly intent: Intent; readonly settings: ResolvedSettings<IntentSettings> }
  | { readonly problem: string } {
  if (!isRecord(value)) return { problem: 'the intent is not a JSON object' };
  const kept = work(value['work']);
  if (kept instanceof type.errors) return { problem: `its work: ${kept.summary}` };
  const read = judgeIntentDocument(value['document']);
  if ('problem' in read) return { problem: `its document: ${read.problem}` };
  const { document } = read;
  if (kept.next !== 'file' && document.outcome !== 'abandoned') {
    return { problem: `it is ${document.outcome}, so it takes no reply of ${kept.next}` };
  }
  if (kept.next === 'review' && document.intent === undefined) {
    return { problem: 'it is to be reviewed and has no draft' };
  }
  const stored = readDraftedSettings(intentSettings, document.settings);
  if ('problem' in stored) return { problem: `its settings: ${stored.problem}` };
  return { intent: { document, work: kept }, settings: stored.settings };
}
