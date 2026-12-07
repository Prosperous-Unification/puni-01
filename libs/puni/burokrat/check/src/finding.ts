import type { PuniCommandBrief } from '@puni-monorepo/shared-command';
import {
  type PuniCheckoutFiles,
  type PuniCheckScope,
  type PuniCommitChange,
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
 * Which references from a file to another path (Markdown links, backticked paths) a run judges:
 * every one, only those whose target the linking file's project owns, or only those leaving it.
 * A reference is judged where its existence is cached correctly: within a project by that
 * project's check, across projects by the cross-project run, which reads every file.
 */
export type PuniReferenceReach =
  | { readonly kind: 'all' }
  | { readonly kind: 'within-project'; readonly projects: readonly PuniRepositoryProject[] }
  | { readonly kind: 'cross-project'; readonly projects: readonly PuniRepositoryProject[] };

/**
 * What a rule judges: the checkout, the project's registry, the composed CLI's commands, the
 * scope of the run, the references it reaches, the project sources the map is read with, the
 * source readers of the run, and the records. A project-level rule judges only what its scope
 * owns.
 */
export interface PuniRuleReading {
  readonly files: PuniCheckoutFiles;
  /** The project's repositories by role, as the system-state `puni.json` registers them. */
  readonly registry: PuniRepositoryRegistry;
  readonly commands: readonly PuniCommandBrief[];
  readonly scope: PuniCheckScope;
  readonly references: PuniReferenceReach;
  readonly projectSources: readonly PuniProjectSource[];
  readonly sources: PuniSourceRegistry;
  readonly records: PuniRecordsCatalog;
  /**
   * How a workflow module's text is read: what it exports by default, read without running it.
   * Absent where workflows are not judged, as in a staged or commit view.
   */
  readonly workflowDeclarations?: { read(text: string): unknown } | undefined;
  /** What the commit judged changes. Absent where no commit is judged. */
  readonly change?: PuniCommitChange | undefined;
}

/** One place a rule does not hold; `remedy` replaces the rule's own for this breach alone. */
export interface PuniRuleBreach {
  readonly path: string;
  readonly message: string;
  readonly remedy?: string;
  /** Every path it is about, `path` among them, when there are several. */
  readonly about?: readonly string[];
}

/**
 * A rule: a stable id, the rules epochs it applies at, what to do when it breaks, and a
 * judgement that is empty when it holds.
 *
 * The epochs keep one contract: a repository that passes keeps passing until it upgrades its
 * pin. So a rule applies to a repository pinned at `pin` when `since <= pin` and, if it has an
 * `until`, `pin < until`. A new rule takes the next epoch as its `since`. A rule made to refuse
 * what it accepted ships as two objects: the old one given `until: N`, and the new one (the same
 * id is allowed) with `since: N`. A rule object ended by an `until` with no successor is retired
 * and listed in `retiredRules`. Deleting a rule outright is a loosening, which keeps the contract,
 * and is not listed.
 */
export interface PuniRepositoryRule {
  /** A stable `subject.rule` id. */
  readonly id: string;
  /** The first rules epoch the rule applies at. */
  readonly since: number;
  /** The first rules epoch the rule no longer applies at; absent while it still applies. */
  readonly until?: number;
  /** What to do about a breach, in the imperative, naming the command when one exists. */
  readonly remedy: string;
  judge(reading: PuniRuleReading): readonly PuniRuleBreach[];
}

/**
 * The level a rule judges at. A `repository` rule runs when the whole repository is judged and
 * for the root project; a `project` rule runs in every scope and judges only what the scope owns,
 * so each finding comes from exactly one project.
 */
export type PuniRuleLevel = 'repository' | 'project';

/** A rule and the level it judges at. */
export interface PuniLeveledRule {
  readonly level: PuniRuleLevel;
  readonly rule: PuniRepositoryRule;
}

/**
 * The rules `check` judges by: each repository type's rule set, the rules of the scoped run
 * `--cross-project-links`, each type's secret rules, which `--staged` and `--commits` apply, and
 * the digest of the `AGENTS.md` rules section from
 * each epoch at which it changed, from which the sets' `agents.rules` rules are made.
 */
export interface PuniCheckRules {
  readonly sets: Readonly<Record<PuniRepositoryType, readonly PuniLeveledRule[]>>;
  readonly crossProject: readonly PuniRepositoryRule[];
  readonly secrets: Readonly<Record<PuniRepositoryType, readonly PuniRepositoryRule[]>>;
  /** The rules `--commits` judges each commit's change by, beside the secret rules. */
  readonly changes: Readonly<Record<PuniRepositoryType, readonly PuniRepositoryRule[]>>;
  readonly agentsRulesDigests: Readonly<Record<number, string>>;
}

/** Every rule of `rules`: every rule set and the scoped runs. */
export function listEveryRule(rules: PuniCheckRules): PuniRepositoryRule[] {
  return [
    ...Object.values(rules.sets).flatMap((set) => set.map(({ rule }) => rule)),
    ...rules.crossProject,
    ...Object.values(rules.secrets).flat(),
    ...Object.values(rules.changes).flat(),
  ];
}

/**
 * The latest rules epoch of `rules`: the largest `since` or `until` of any of them, 1 when there
 * is none.
 */
export function latestEpoch(rules: Iterable<PuniRepositoryRule>): number {
  let latest = 1;
  for (const rule of rules) latest = Math.max(latest, rule.since, rule.until ?? 1);
  return latest;
}

/** Whether `rule` applies to a repository pinned at the rules epoch `pin`. */
export function appliesAt(rule: PuniRepositoryRule, pin: number): boolean {
  return rule.since <= pin && (rule.until === undefined || pin < rule.until);
}

/** The findings `rule` makes of `reading`: each breach under the rule's id and remedy. */
export function applyRule(rule: PuniRepositoryRule, reading: PuniRuleReading): PuniRuleFinding[] {
  return rule.judge(reading).map((breach) => ({
    rule: rule.id,
    path: breach.path,
    message: breach.message,
    remedy: breach.remedy ?? rule.remedy,
    ...(breach.about === undefined ? {} : { about: breach.about }),
  }));
}

/** Whether `reach` judges a reference from the file at `from` to the path `to`. */
export function reachesReference(reach: PuniReferenceReach, from: string, to: string): boolean {
  if (reach.kind === 'all') return true;
  const sameOwner = findOwner(reach.projects, to) === findOwner(reach.projects, from);
  return reach.kind === 'within-project' ? sameOwner : !sameOwner;
}
