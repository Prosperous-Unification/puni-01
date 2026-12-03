import { isRecord } from '@puni-monorepo/shared-checkout';
import {
  type InspectSettings,
  inspectSettings,
  type ResolvedSettings,
} from '@puni-monorepo/shared-planning';
import { type InspectionDocument, judgeInspectionDocument } from '@puni-monorepo/shared-records';
import { type } from 'arktype';
import type { RecordValues } from './replies';

/** Where each reply may lead. `file` ends the run's questions; no reply comes from there. */
export const inspectionTargets = {
  ask: ['assess', 'ask', 'interview', 'conclude', 'file'],
  assess: ['ask', 'conclude', 'interview'],
  interview: ['file', 'reassess', 'conclude', 'interview'],
  reassess: ['assess', 'ask', 'conclude', 'interview'],
  conclude: ['file'],
} as const;

/** A node that takes a reply. */
export type InspectionNode = keyof typeof inspectionTargets;

/** Where a reply can lead. */
export type InspectionTarget = InspectionNode | 'file';

const work = type({
  '+': 'reject',
  next: "'ask' | 'assess' | 'interview' | 'reassess' | 'conclude' | 'file'",
  'asking?': { '+': 'reject', stamp: 'string > 0', saturated: 'boolean' },
  'record?': {
    '+': 'reject',
    title: 'string > 0',
    topics: 'string > 0',
    summary: 'string > 0',
  },
});

/** What a run keeps beside its document until it is filed. */
export interface InspectionWork {
  /** The node the next reply comes from. */
  readonly next: InspectionTarget;
  /** The round whose questions are not scored yet. */
  readonly asking?: { readonly stamp: string; readonly saturated: boolean };
  /** What the record is filed under, once known. */
  readonly record?: RecordValues;
}

/**
 * An inspection while it runs: at every step the whole document its record would hold, with the
 * outcome it would end in now, and its {@link InspectionWork}.
 */
export interface Inspection {
  readonly document: InspectionDocument;
  readonly work: InspectionWork;
}

/** What a run starts from. */
export type InspectionStart = Pick<
  InspectionDocument,
  'revision' | 'goal' | 'commit' | 'tree' | 'supersedes' | 'carriedFrom' | 'reconciles'
> & {
  readonly run: { readonly id: string; readonly startedAt: string };
  readonly settings: ResolvedSettings<InspectSettings>;
};

/** The inspection of a run that has had no reply. */
export function startInspection({ run, ...given }: InspectionStart): Inspection {
  const document: InspectionDocument = {
    schema: 'puni.inspection/1',
    ...given,
    run: { ...run, endedAt: run.startedAt },
    facts: [],
    questions: [],
    tickets: [],
    answers: [],
    notices: [],
    reassessments: [],
    rounds: [],
    stamps: [],
    leftRounds: [],
    assumptions: [],
    groups: [],
    calibration: {
      brier: { score: null, of: 0 },
      audited: { hits: 0, of: 0 },
      unaudited: { hits: 0, of: 0 },
    },
    direction: '',
    outcome: 'inconclusive',
  };
  return { document, work: { next: 'ask' } };
}

/** The settings an inspection document holds, or `undefined` when they are not those of `inspect`. */
export function settingsOfInspection(
  document: Pick<InspectionDocument, 'settings'>,
): InspectSettings | undefined {
  const { settings } = document;
  const values = isRecord(settings) ? inspectSettings.schema(settings['values']) : undefined;
  return values instanceof type.errors ? undefined : values;
}

/** The inspection `value` is, with its settings, or why it is none. */
export function readInspection(
  value: unknown,
):
  | { readonly inspection: Inspection; readonly settings: InspectSettings }
  | { readonly problem: string } {
  if (!isRecord(value)) return { problem: 'the inspection is not a JSON object' };
  const kept = work(value['work']);
  if (kept instanceof type.errors) return { problem: `its work: ${kept.summary}` };
  const read = judgeInspectionDocument(value['document']);
  if ('problem' in read) return { problem: `its document: ${read.problem}` };
  const settings = settingsOfInspection(read.document);
  if (settings === undefined) return { problem: 'its settings are not those of inspect' };
  return { settings, inspection: { document: read.document, work: kept } };
}
