import { isRecord } from '@puni-monorepo/shared-checkout';
import { readDraftedSettings, unsettledEnding } from '@puni-monorepo/shared-drafting';
import {
  type PuniIntentSettings,
  intentSettings,
  type PuniResolvedPlanningSettings,
} from '@puni-monorepo/shared-planning';
import {
  type PuniInspectionDocument,
  type PuniIntentDocument,
  type PuniIntentDraft,
  judgeIntentDocument,
  type PuniRecordRef,
} from '@puni-monorepo/shared-records';
import { type } from 'arktype';
import { basisOf } from './basis';

export const intentTargets = {
  draft: ['review', 'file'],
  review: ['draft', 'file'],
} as const;

export type PuniIntentNode = keyof typeof intentTargets;

export type PuniIntentTarget = PuniIntentNode | 'file';

const work = type({ '+': 'reject', next: "'draft' | 'review' | 'file'" });

export interface PuniIntent {
  readonly document: PuniIntentDocument;
  readonly work: { readonly next: PuniIntentTarget };
}

export function unsettled(draft?: PuniIntentDraft) {
  return { ...unsettledEnding, ...(draft === undefined ? {} : { intent: draft }) };
}

export interface PuniIntentStart extends Pick<PuniIntentDocument, 'revision' | 'replaces'> {
  readonly run: { readonly id: string; readonly startedAt: string };
  readonly inspection: { readonly ref: PuniRecordRef; readonly document: PuniInspectionDocument };
  readonly settings: PuniResolvedPlanningSettings<PuniIntentSettings>;
  readonly group?: string | undefined;
}

/** Whether the inspection is one to build on is the caller's to judge. */
export function startIntent({
  revision,
  run,
  inspection: { ref, document: inspection },
  replaces,
  settings,
  group,
}: PuniIntentStart): PuniIntent {
  const document: PuniIntentDocument = {
    schema: 'puni.intent/1',
    revision,
    run: { ...run, endedAt: run.startedAt },
    derivedFrom: ref,
    replaces,
    ...(group === undefined ? {} : { group }),
    goal: inspection.goal,
    direction: inspection.direction,
    basis: basisOf(inspection),
    settings,
    rounds: [],
    reviews: [],
    ...unsettled(),
  };
  return { document, work: { next: 'draft' } };
}

export function readIntent(value: unknown):
  | {
      readonly intent: PuniIntent;
      readonly settings: PuniResolvedPlanningSettings<PuniIntentSettings>;
    }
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
