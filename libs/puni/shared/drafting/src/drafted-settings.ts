import type {
  ResolvedSettings,
  SettingsDefinition,
  WithAcceptance,
} from '@puni-monorepo/shared-planning';
import type { StoredAcceptance } from '@puni-monorepo/shared-records';
import { type } from 'arktype';

const filed = type({
  source: 'string > 0',
  commit: 'string > 0 | null',
  digest: 'string > 0',
  overrides: type({ '[string]': 'unknown' }),
  values: 'unknown',
});
const resolved = filed.onUndeclaredKey('reject');

const wrongWaiver = 'they waive acceptance, which only a committed settings file alone can do';

/** Whether `values` of `workflow` waive nothing, or come from a committed file with nothing set on top. */
function isWaiverAllowed(
  workflow: string,
  { source, commit, overrides }: typeof filed.infer,
  { acceptance }: WithAcceptance,
): boolean {
  const isFromFile = commit !== null && source.startsWith(`puni-planning/${workflow}/`);
  return acceptance !== 'waived' || (isFromFile && Object.keys(overrides).length === 0);
}

/**
 * The settings a document keeps, checked against `definition`, or what is wrong with them. Settings
 * that waive acceptance count only as they are resolved: from a committed file, with nothing set on top.
 */
export function readDraftedSettings<Values extends WithAcceptance>(
  definition: SettingsDefinition<Values>,
  stored: unknown,
): { readonly settings: ResolvedSettings<Values> } | { readonly problem: string } {
  const { workflow } = definition;
  const read = resolved(stored);
  if (read instanceof type.errors) return { problem: read.summary };
  const values = definition.schema(read.values);
  if (values instanceof type.errors) {
    return { problem: `they are not those of ${workflow}: ${values.summary}` };
  }
  const problems = definition.judgeSettings(values);
  if (problems.length > 0) return { problem: problems.join('; ') };
  return isWaiverAllowed(workflow, read, values)
    ? { settings: { ...read, values } }
    : { problem: wrongWaiver };
}

/**
 * The settings the filed document of `workflow` keeps, so far as `schema` reads their values, or what
 * is wrong with them. Any other key may be there, or not: the settings of a workflow change, and what
 * was filed under earlier ones stays. A waiver counts as it does for {@link readDraftedSettings}.
 */
export function readFiledSettings<Values extends WithAcceptance>(
  workflow: string,
  schema: (values: unknown) => Values | type.errors,
  stored: unknown,
): { readonly settings: ResolvedSettings<Values> } | { readonly problem: string } {
  const read = filed(stored);
  if (read instanceof type.errors) return { problem: read.summary };
  const values = schema(read.values);
  if (values instanceof type.errors) {
    return { problem: `they are not those of ${workflow}: ${values.summary}` };
  }
  return isWaiverAllowed(workflow, read, values)
    ? { settings: { ...read, values } }
    : { problem: wrongWaiver };
}

/**
 * Why a draft is in force without a review, where `settings`, as {@link readDraftedSettings} answers
 * them, waive it; `undefined` where its owner must review it. `irreversible` is the ids of its
 * choices that cannot be undone.
 */
export function waive(
  { values, source, commit, digest }: ResolvedSettings<WithAcceptance>,
  irreversible: readonly string[],
): StoredAcceptance | undefined {
  if (values.acceptance !== 'waived' || commit === null) return undefined;
  return { kind: 'waived', settings: { path: source, commit, digest }, irreversible };
}
