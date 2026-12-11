import { ideaRulesVersion, type PuniRegisteredRepository } from '@puni-monorepo/shared-checkout';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import type { PuniPlanSdk } from './plan-run';

/** A waiting idea whose due day has come, as `puni navigator idea due` lists it. */
export interface PuniPlanDueIdea {
  readonly path: string;
  readonly title: string;
  readonly asked: string | null;
  readonly due: string | null;
  readonly conditions: readonly { readonly id: string; readonly text: string }[];
}

/**
 * The ideas due today, asked for at the start of every plan run so the run weighs them against its
 * goal; none where the repository pins a rules version before ideas, as it has none to hold.
 */
export async function dueIdeasOf(
  puni: PuniPlanSdk,
  found: PuniRegisteredRepository,
  env: PuniServiceCallEnv,
): Promise<readonly PuniPlanDueIdea[]> {
  if (found.registry.rulesVersion < ideaRulesVersion) return [];
  const { output } = await puni.navigator.idea.due({ input: {}, env });
  return output;
}

/**
 * The line a plan run ends with for the due ideas none of its points cites as evidence, so they come
 * up once without becoming points of a plan they do not touch; undefined when there are none.
 */
export function unraisedIdeasNote(
  dueIdeas: readonly PuniPlanDueIdea[],
  points: readonly { readonly evidence: readonly string[] }[],
): string | undefined {
  const cited = points.flatMap(({ evidence }) => evidence).join('\n');
  const unraised = dueIdeas.filter(({ path }) => !cited.includes(path)).length;
  if (unraised === 0) return undefined;
  const ideas = unraised === 1 ? '1 idea is' : `${String(unraised)} ideas are`;
  return `${ideas} due and not part of this plan: run puni navigator idea due`;
}
