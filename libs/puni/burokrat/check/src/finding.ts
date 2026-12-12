import type { PuniCommandBrief } from '@puni-monorepo/shared-command';
import {
  type PuniCheckoutFiles,
  type PuniCheckScope,
  type PuniCommitCheckout,
  findOwner,
  type PuniRepositoryProject,
  type PuniProjectSource,
  type PuniRepositoryRegistry,
  type PuniRepositoryType,
  type PuniSourceRegistry,
} from '@puni-monorepo/shared-checkout';
import type { PuniRuleFinding } from '@puni-monorepo/shared-failures';
import type { PuniRecordsCatalog } from '@puni-monorepo/shared-records';

export { type PuniRuleFinding, formatFinding } from '@puni-monorepo/shared-failures';

/**
 * A reference is judged where its existence is cached correctly: within a project by that
 * project's check, across projects by the cross-project run, which reads every file.
 */
export type PuniReferenceReach =
  | { readonly kind: 'all' }
  | { readonly kind: 'within-project'; readonly projects: readonly PuniRepositoryProject[] }
  | { readonly kind: 'cross-project'; readonly projects: readonly PuniRepositoryProject[] };

/** Commit checks receive the history view alongside the files visible to a rule. */
export interface PuniRuleReading {
  readonly files: PuniCheckoutFiles;
  readonly registry: PuniRepositoryRegistry;
  readonly commands: readonly PuniCommandBrief[];
  readonly scope: PuniCheckScope;
  readonly references: PuniReferenceReach;
  readonly projectSources: readonly PuniProjectSource[];
  readonly sources: PuniSourceRegistry;
  readonly records: PuniRecordsCatalog;
  /** Reads a module without running it; absent where workflows are not judged, as in a staged or commit view. */
  readonly workflowDeclarations?: { read(text: string): unknown } | undefined;
  /** Absent where no commit is judged. */
  readonly commit?: Pick<PuniCommitCheckout, 'readChange' | 'readIntegration'> | undefined;
}

/** `remedy` replaces the rule's own for this breach alone. */
export interface PuniRuleBreach {
  readonly path: string;
  readonly message: string;
  readonly remedy?: string;
  readonly about?: readonly string[];
}

/**
 * A repository that passes keeps passing until it raises its pin: a rule made to refuse what it
 * accepted ships as two objects, the old one with `until: N`, the new one (same id allowed) with
 * `since: N`. An `until` with no successor is listed in `retiredRules`; deleting a rule is a
 * loosening and is not listed. A version that ends at or before the oldest pin a governed
 * repository holds is deleted: a repository pinned below that rules version loses it without a finding.
 */
export interface PuniRepositoryRule {
  readonly id: string;
  readonly since: number;
  readonly until?: number;
  /** In the imperative, naming the command when one exists. */
  readonly remedy: string;
  judge(reading: PuniRuleReading): readonly PuniRuleBreach[];
}

/** A `project` rule judges only what the scope owns, so each finding comes from exactly one project. */
export type PuniRuleLevel = 'repository' | 'project';

export interface PuniLeveledRule {
  readonly level: PuniRuleLevel;
  readonly rule: PuniRepositoryRule;
}

export interface PuniCheckRules {
  readonly sets: Readonly<Record<PuniRepositoryType, readonly PuniLeveledRule[]>>;
  readonly crossProject: readonly PuniRepositoryRule[];
  /** Rules that judge each file alone, so they run on the staged files and on each commit's: secrets, and a review record's format. */
  readonly perFile: Readonly<Record<PuniRepositoryType, readonly PuniRepositoryRule[]>>;
  readonly changes: Readonly<Record<PuniRepositoryType, readonly PuniRepositoryRule[]>>;
  readonly agentsRulesDigests: Readonly<Record<number, string>>;
}

export function listEveryRule(rules: PuniCheckRules): PuniRepositoryRule[] {
  return [
    ...Object.values(rules.sets).flatMap((set) => set.map(({ rule }) => rule)),
    ...rules.crossProject,
    ...Object.values(rules.perFile).flat(),
    ...Object.values(rules.changes).flat(),
  ];
}

export function latestRulesVersionOf(rules: Iterable<PuniRepositoryRule>): number {
  let latest = 1;
  for (const rule of rules) latest = Math.max(latest, rule.since, rule.until ?? 1);
  return latest;
}

export function appliesAt(rule: PuniRepositoryRule, pin: number): boolean {
  return rule.since <= pin && (rule.until === undefined || pin < rule.until);
}

export function findingsOfRule(
  rule: PuniRepositoryRule,
  reading: PuniRuleReading,
): PuniRuleFinding[] {
  return rule.judge(reading).map((breach) => ({
    rule: rule.id,
    path: breach.path,
    message: breach.message,
    remedy: breach.remedy ?? rule.remedy,
    ...(breach.about === undefined ? {} : { about: breach.about }),
  }));
}

export function reachesReference(reach: PuniReferenceReach, from: string, to: string): boolean {
  if (reach.kind === 'all') return true;
  const sameOwner = findOwner(reach.projects, to) === findOwner(reach.projects, from);
  return reach.kind === 'within-project' ? sameOwner : !sameOwner;
}
