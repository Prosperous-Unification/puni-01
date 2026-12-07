import { isRecord } from '@puni-monorepo/shared-checkout';
import { readDraftedSettings, readFiledSettings } from '@puni-monorepo/shared-drafting';
import {
  type PuniInspectSettings,
  inspectSettings,
  type PuniOutcomeSettings,
  outcomeSettingsSchema,
  type PuniResolvedPlanningSettings,
} from '@puni-monorepo/shared-planning';
import {
  type PuniInspectionDocument,
  judgeInspectionDocument,
  type PuniRecordValues,
} from '@puni-monorepo/shared-records';
import { type } from 'arktype';
import { askReplySchema } from './replies';

export const inspectionTargets = {
  ask: ['assess', 'ask', 'interview', 'conclude', 'file'],
  assess: ['ask', 'conclude', 'interview'],
  interview: ['file', 'reassess', 'assess', 'conclude', 'interview'],
  reassess: ['assess', 'ask', 'conclude', 'interview'],
  conclude: ['file'],
} as const;

export type PuniInspectionNode = keyof typeof inspectionTargets;

export type PuniInspectionTarget = PuniInspectionNode | 'file';

const work = type({
  '+': 'reject',
  next: "'ask' | 'assess' | 'interview' | 'reassess' | 'conclude' | 'file'",
  'asking?': {
    '+': 'reject',
    stamp: 'string > 0',
    saturated: 'boolean',
    revisions: askReplySchema.get('revisions'),
  },
  'deferrals?': 'string[]',
  'record?': {
    '+': 'reject',
    title: 'string > 0',
    topics: 'string > 0',
    summary: 'string > 0',
  },
});

export interface PuniInspectionRunProgress {
  readonly next: PuniInspectionTarget;
  readonly asking?: {
    readonly stamp: string;
    readonly saturated: boolean;
    readonly revisions: PuniInspectionDocument['rounds'][number]['revisions'];
  };
  readonly deferrals?: readonly string[];
  readonly record?: PuniRecordValues;
}

export interface PuniInspection {
  readonly document: PuniInspectionDocument;
  readonly work: PuniInspectionRunProgress;
}

export type PuniInspectionStart = Pick<
  PuniInspectionDocument,
  'revision' | 'goal' | 'commit' | 'tree' | 'supersedes' | 'carriedFrom' | 'reconciles'
> & {
  readonly run: { readonly id: string; readonly startedAt: string };
  readonly settings: PuniResolvedPlanningSettings<PuniInspectSettings>;
};

export function startInspection({ run, ...given }: PuniInspectionStart): PuniInspection {
  const document: PuniInspectionDocument = {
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

export function settingsOfInspection({
  settings,
}: Pick<PuniInspectionDocument, 'settings'>): PuniInspectSettings | undefined {
  const read = readDraftedSettings(inspectSettings, settings);
  return 'problem' in read ? undefined : read.settings.values;
}

export function outcomeSettingsOf({
  settings,
}: Pick<PuniInspectionDocument, 'settings'>): PuniOutcomeSettings | undefined {
  const read = readFiledSettings(inspectSettings.workflow, outcomeSettingsSchema, settings);
  return 'problem' in read ? undefined : read.settings.values;
}

export function readInspection(
  value: unknown,
):
  | { readonly inspection: PuniInspection; readonly settings: PuniInspectSettings }
  | { readonly problem: string } {
  if (!isRecord(value)) return { problem: 'the inspection is not a JSON object' };
  const kept = work(value['work']);
  if (kept instanceof type.errors) return { problem: `its work: ${kept.summary}` };
  const read = judgeInspectionDocument(value['document']);
  if ('problem' in read) return { problem: `its document: ${read.problem}` };
  const stored = readDraftedSettings(inspectSettings, read.document.settings);
  if ('problem' in stored) return { problem: `its settings: ${stored.problem}` };
  return { settings: stored.settings.values, inspection: { document: read.document, work: kept } };
}
