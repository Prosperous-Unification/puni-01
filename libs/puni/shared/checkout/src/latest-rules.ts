import type { PuniRuleFinding } from '@puni-monorepo/shared-failures';
import { PuniRulesPinAhead } from './failures';
import type { PuniRepositoryRegistry, PuniRepositoryType } from './registry';

export const rulesUpgradeCommand = 'puni burokrat repo upgrade';

export type PuniUpgradeTexts = Readonly<
  Record<PuniRepositoryType, Readonly<Record<string, string>>>
>;

/** The Burokrat check library supplies it, so a group that raises the pin needs none of that library. */
export interface PuniLatestRules {
  readonly rulesVersion: number;
  judge(
    cwd: string,
    texts: PuniUpgradeTexts,
  ): Readonly<Record<PuniRepositoryType, readonly PuniRuleFinding[]>>;
  holdsRulesOf(section: string, rulesVersion: number): boolean;
}

export function requirePinReached(
  registry: PuniRepositoryRegistry,
  latest: number,
  version: string,
): void {
  if (registry.rulesVersion > latest) {
    throw new PuniRulesPinAhead({ details: { pin: registry.rulesVersion, latest, version } });
  }
}
