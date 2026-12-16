import {
  handedAway,
  isCommittedSettingsFile,
  pinnedPlanSettings,
  type PuniResolvedPlanningSettings,
  type PuniPlanningSettingsDefinition,
  type PuniAcceptanceSettings,
} from '@puni-monorepo/shared-planning';
import type { PuniStoredAcceptance } from '@puni-monorepo/shared-records';
import { type } from 'arktype';

const filed = type({
  source: 'string > 0',
  commit: 'string > 0 | null',
  digest: 'string > 0',
  overrides: type({ '[string]': 'unknown' }),
  values: 'unknown',
});
const resolved = filed.onUndeclaredKey('reject');

const wrongWaiver = (handed: readonly string[]) =>
  `they ${handed.join(' and ')}, which only a committed settings file alone can do`;

function waiverProblem(
  workflow: string,
  { source, commit, overrides }: typeof filed.infer,
  values: PuniAcceptanceSettings,
): string | undefined {
  const handed = handedAway(values);
  const isFromFile = isCommittedSettingsFile(workflow, source, commit);
  return handed.length === 0 || (isFromFile && Object.keys(overrides).length === 0)
    ? undefined
    : wrongWaiver(handed);
}

export function readDraftedSettings<Values extends PuniAcceptanceSettings>(
  definition: PuniPlanningSettingsDefinition<Values>,
  stored: unknown,
): { readonly settings: PuniResolvedPlanningSettings<Values> } | { readonly problem: string } {
  const { workflow } = definition;
  if (
    workflow === 'plan' &&
    typeof stored === 'object' &&
    stored !== null &&
    'strictnessSettings' in stored
  ) {
    const pinned = pinnedPlanSettings(stored);
    if (pinned.settings === undefined) return { problem: pinned.problem };
    const values = definition.schema(pinned.settings.values);
    return values instanceof type.errors
      ? { problem: values.summary }
      : { settings: { ...pinned.settings, values } };
  }
  const read = resolved(stored);
  if (read instanceof type.errors) return { problem: read.summary };
  const values = definition.schema(read.values);
  if (values instanceof type.errors) {
    return { problem: `they are not those of ${workflow}: ${values.summary}` };
  }
  const problems = definition.judgeSettings(values);
  if (problems.length > 0) return { problem: problems.join('; ') };
  const problem = waiverProblem(workflow, read, values);
  return problem === undefined ? { settings: { ...read, values } } : { problem };
}

/** Other keys may be there: a workflow's settings change, and what was filed under earlier ones stays. */
export function readFiledSettings<Values extends PuniAcceptanceSettings>(
  workflow: string,
  schema: (values: unknown) => Values | type.errors,
  stored: unknown,
): { readonly settings: PuniResolvedPlanningSettings<Values> } | { readonly problem: string } {
  const read = filed(stored);
  if (read instanceof type.errors) return { problem: read.summary };
  const values = schema(read.values);
  if (values instanceof type.errors) {
    return { problem: `they are not those of ${workflow}: ${values.summary}` };
  }
  const problem = waiverProblem(workflow, read, values);
  return problem === undefined ? { settings: { ...read, values } } : { problem };
}

export function waivedAcceptanceOf(
  { values, source, commit, digest }: PuniResolvedPlanningSettings<PuniAcceptanceSettings>,
  irreversible: readonly string[],
): PuniStoredAcceptance | undefined {
  if (values.acceptance !== 'waived' || commit === null) return undefined;
  return { kind: 'waived', settings: { path: source, commit, digest }, irreversible };
}
