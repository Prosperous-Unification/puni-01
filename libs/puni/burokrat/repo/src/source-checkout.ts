import { type PuniLatestRules, readRulesSection } from '@puni-monorepo/shared-checkout';
import type { PuniProgramBuildFacts } from '@puni-monorepo/shared-command';
import { PuniSourceRulesMissing, PuniSourceRulesStale } from './failures';

export interface PuniShippedRepositorySource {
  readonly rules: string;
  readonly owner: string;
}

/** Reads nothing on disk, so an installed `puni` sets up repositories as a checkout does. */
export function readSourceCheckout({
  programSource,
  latestRules,
}: {
  readonly programSource: PuniProgramBuildFacts;
  readonly latestRules: PuniLatestRules;
}): PuniShippedRepositorySource {
  const file = `the AGENTS.md puni ${programSource.version} ships`;
  const rules = readRulesSection(programSource.agents);
  if (rules === undefined) throw new PuniSourceRulesMissing({ details: { file } });
  if (!latestRules.holdsRulesOf(rules, latestRules.rulesVersion)) {
    throw new PuniSourceRulesStale({ details: { file, rulesVersion: latestRules.rulesVersion } });
  }
  return { rules, owner: programSource.owner };
}
