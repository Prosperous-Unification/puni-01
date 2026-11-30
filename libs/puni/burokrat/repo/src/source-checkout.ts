import { type LatestRules, readRulesSection } from '@puni-monorepo/shared-checkout';
import type { ProgramSource } from '@puni-monorepo/shared-command';
import { SourceRulesMissing, SourceRulesStale } from './failures';

/** What a new or upgraded repository takes from the program that sets it up. */
export interface SourceCheckout {
  /** The rules section of the `AGENTS.md` puni ships, byte for byte: that of the latest epoch. */
  readonly rules: string;
  /** The owner of the GitHub repository puni was built from. */
  readonly owner: string;
}

/**
 * The {@link SourceCheckout} that `programSource` carries, read from nothing on disk, so an
 * installed `puni` sets up a repository as one run from its own checkout does.
 *
 * @throws SourceRulesMissing when the shipped `AGENTS.md` has no rules section.
 * @throws SourceRulesStale when that section is not the rules of `latestRules.epoch`.
 */
export function readSourceCheckout({
  programSource,
  latestRules,
}: {
  readonly programSource: ProgramSource;
  readonly latestRules: LatestRules;
}): SourceCheckout {
  const file = `the AGENTS.md puni ${programSource.version} ships`;
  const rules = readRulesSection(programSource.agents);
  if (rules === undefined) throw new SourceRulesMissing({ details: { file } });
  if (!latestRules.holdsRulesOf(rules, latestRules.epoch)) {
    throw new SourceRulesStale({ details: { file, epoch: latestRules.epoch } });
  }
  return { rules, owner: programSource.owner };
}
