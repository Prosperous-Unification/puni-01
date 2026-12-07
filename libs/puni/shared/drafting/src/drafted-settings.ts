import {
  handedAway,
  settingsDirectory,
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

/** Why settings that hand away what is the owner's do not count. */
const wrongWaiver = (handed: readonly string[]) =>
  `they ${handed.join(' and ')}, which only a committed settings file alone can do`;

/**
 * Why `values` of `workflow` do not count: they hand away what is the owner's (see `handedAway`)
 * and do not come from a committed file with nothing set on top. `undefined` where they count.
 */
function waiverProblem(
  workflow: string,
  { source, commit, overrides }: typeof filed.infer,
  values: PuniAcceptanceSettings,
): string | undefined {
  const handed = handedAway(values);
  const isFromFile = commit !== null && source.startsWith(settingsDirectory(workflow));
  return handed.length === 0 || (isFromFile && Object.keys(overrides).length === 0)
    ? undefined
    : wrongWaiver(handed);
}

/**
 * The settings a document keeps, checked against `definition`, or what is wrong with them. Settings
 * that waive acceptance count only as they are resolved: from a committed file, with nothing set on top.
 */
export function readDraftedSettings<Values extends PuniAcceptanceSettings>(
  definition: PuniPlanningSettingsDefinition<Values>,
  stored: unknown,
): { readonly settings: PuniResolvedPlanningSettings<Values> } | { readonly problem: string } {
  const { workflow } = definition;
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

/**
 * The settings the filed document of `workflow` keeps, so far as `schema` reads their values, or what
 * is wrong with them. Any other key may be there, or not: the settings of a workflow change, and what
 * was filed under earlier ones stays. A waiver counts as it does for {@link readDraftedSettings}.
 */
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

/**
 * Why a draft is in force without a review, where `settings`, as {@link readDraftedSettings} answers
 * them, waive it; `undefined` where its owner must review it. `irreversible` is the ids of its
 * choices that cannot be undone.
 */
export function waivedAcceptanceOf(
  { values, source, commit, digest }: PuniResolvedPlanningSettings<PuniAcceptanceSettings>,
  irreversible: readonly string[],
): PuniStoredAcceptance | undefined {
  if (values.acceptance !== 'waived' || commit === null) return undefined;
  return { kind: 'waived', settings: { path: source, commit, digest }, irreversible };
}
