import {
  type PuniCheckoutFiles,
  type PuniCheckScope,
  type PuniCommitCheckout,
  compareBytes,
  findCheckoutDefect,
  isRepositoryLevel,
  type PuniLatestRules,
  openSourceRegistry,
  type PuniRepositoryRegistry,
  type PuniRepositoryType,
  repositoryScope,
  requirePinReached,
  type PuniUpgradeTexts,
} from '@puni-monorepo/shared-checkout';
import type { PuniRuleFinding } from '@puni-monorepo/shared-failures';
import type { PuniRecordsCheck } from '@puni-monorepo/shared-records';
import { digestRulesSection, rulesDigestAt } from './agents-rules';
import type {
  PuniCheckInput,
  PuniCheckRequirements,
  PuniNewerRules,
  PuniRepositoryChecker,
} from './contract';
import {
  appliesAt,
  findingsOfRule,
  type PuniCheckRules,
  formatFinding,
  latestRulesVersionOf,
  type PuniLeveledRule,
  listEveryRule,
  type PuniReferenceReach,
  type PuniRepositoryRule,
  type PuniRuleReading,
} from './finding';
import {
  PuniCommitRangeRefused,
  PuniMergedNeedsCommits,
  PuniProjectScopeRefused,
  PuniScopeOptionsConflict,
} from './failures';

type CheckServices = PuniCheckRequirements & { readonly checkRules: PuniCheckRules };

type CheckMode =
  | { readonly kind: 'whole' }
  | { readonly kind: 'project'; readonly name: string }
  | { readonly kind: 'cross-project' }
  | { readonly kind: 'staged' }
  | {
      readonly kind: 'commits';
      readonly base: string;
      readonly head: string;
      readonly merged: boolean;
    };

interface RunPlan {
  readonly scope: PuniCheckScope;
  readonly references: PuniReferenceReach;
  readonly rules: readonly PuniRepositoryRule[];
  readonly label: string;
}

const needsState = new Set<CheckMode['kind']>(['project', 'cross-project']);

/** Refuses `...` and an end starting `^`, which would negate it. */
function parseCommitRange(range: string): { readonly base: string; readonly head: string } {
  const [base, head, ...rest] = range.split('..');
  if (
    base === undefined ||
    head === undefined ||
    rest.length > 0 ||
    base === '' ||
    head === '' ||
    head.startsWith('.') ||
    base.startsWith('^') ||
    head.startsWith('^')
  ) {
    throw new PuniCommitRangeRefused({ details: { range } });
  }
  return { base, head };
}

function locateInCommit(
  finding: PuniRuleFinding,
  shortHash: string,
  base: string,
  merged: boolean,
): PuniRuleFinding {
  const removal = merged
    ? `${shortHash} is merged, so it is public and stays in history: rotate any credential it exposed, and open a pull request that removes it`
    : `${shortHash} is pushed, so it is public: rotate any credential it exposed, and before merge rewrite the branch so that no commit holds it (\`git rebase -i ${base}\`, edit ${shortHash}, \`git push --force-with-lease\`)`;
  return {
    ...finding,
    path: `${shortHash}:${finding.path}`,
    remedy: `${finding.remedy}; ${removal}`,
  };
}

function selectMode(request: PuniCheckInput, type: PuniRepositoryType): CheckMode {
  const modes: (readonly [string, CheckMode])[] = [];
  if (request.project !== undefined) {
    modes.push(['--project', { kind: 'project', name: request.project }]);
  }
  if (request.crossProjectLinks === true) {
    modes.push(['--cross-project-links', { kind: 'cross-project' }]);
  }
  if (request.staged === true) modes.push(['--staged', { kind: 'staged' }]);
  if (request.commits !== undefined) {
    const range = parseCommitRange(request.commits);
    modes.push(['--commits', { kind: 'commits', ...range, merged: request.merged === true }]);
  } else if (request.merged === true) {
    throw new PuniMergedNeedsCommits();
  }
  if (modes.length > 1) {
    throw new PuniScopeOptionsConflict({ details: { options: modes.map(([option]) => option) } });
  }
  const [chosen] = modes;
  if (chosen === undefined) return { kind: 'whole' };
  const [option, mode] = chosen;
  if (needsState.has(mode.kind) && type !== 'system-state') {
    throw new PuniProjectScopeRefused({ details: { option, type } });
  }
  return mode;
}

function countRules(rules: readonly PuniRepositoryRule[]): string {
  return `${String(rules.length)} ${rules.length === 1 ? 'rule' : 'rules'}`;
}

function sortedFindings(findings: readonly PuniRuleFinding[]): PuniRuleFinding[] {
  return findings
    .map((finding) => ({ finding, line: formatFinding(finding) }))
    .sort((left, right) => compareBytes(left.line, right.line))
    .map(({ finding }) => finding);
}

function listNewer(rules: readonly PuniRepositoryRule[], pin: number): string[] {
  const ids = rules.filter((rule) => rule.since > pin).map(({ id }) => id);
  return [...new Set(ids)].sort(compareBytes);
}

function readWhole(
  { commandCatalog, projectSources, sourceReaders, recordsCatalog }: CheckServices,
  files: PuniCheckoutFiles,
  registry: PuniRepositoryRegistry,
  workflowDeclarations?: PuniRuleReading['workflowDeclarations'],
): PuniRuleReading {
  return {
    files,
    registry,
    commands: commandCatalog.list(),
    scope: repositoryScope,
    references: { kind: 'all' },
    projectSources,
    sources: openSourceRegistry(sourceReaders),
    records: recordsCatalog,
    workflowDeclarations,
  };
}

function judgeOrDefect(run: () => PuniRuleFinding[]): PuniRuleFinding[] {
  try {
    return run();
  } catch (caught) {
    const defect = findCheckoutDefect(caught);
    if (defect === undefined) throw caught;
    return [defect];
  }
}

function judgeCommits(
  services: CheckServices,
  registry: PuniRepositoryRegistry,
  commits: readonly PuniCommitCheckout[],
  rules: readonly PuniRepositoryRule[],
  changes: readonly PuniRepositoryRule[],
  { base, merged }: { readonly base: string; readonly merged: boolean },
): PuniRuleFinding[] {
  return commits.flatMap((commit) => {
    const { shortHash, files } = commit;
    const reading = { ...readWhole(services, files, registry), commit };
    const changed = changes
      .flatMap((rule) => findingsOfRule(rule, reading))
      .map((finding) => ({ ...finding, path: `${shortHash}:${finding.path}` }));
    const added = [files, commit.message]
      .flatMap((view) => {
        const addedReading = readWhole(services, view, registry);
        return rules.flatMap((rule) => findingsOfRule(rule, addedReading));
      })
      .map((finding) => locateInCommit(finding, shortHash, base, merged));
    return [...changed, ...added];
  });
}

function selectProjectRules(
  rules: readonly PuniLeveledRule[],
  scope: PuniCheckScope,
): readonly PuniRepositoryRule[] {
  const levels = isRepositoryLevel(scope) ? ['repository', 'project'] : ['project'];
  return rules.filter(({ level }) => levels.includes(level)).map(({ rule }) => rule);
}

/** Every project check and the cross-project check together find what the whole check finds. */
export function createRepositoryCheck(services: CheckServices): PuniRepositoryChecker {
  const { checkoutRegistry, checkoutFiles, checkoutProjectScope, programSource, checkRules } =
    services;
  const latest = latestRulesVersionOf(listEveryRule(checkRules));
  const plan = (
    mode: Exclude<CheckMode, { kind: 'commits' }>,
    type: PuniRepositoryType,
    files: PuniCheckoutFiles,
  ): RunPlan => {
    const rules = checkRules.sets[type];
    switch (mode.kind) {
      case 'whole':
        return {
          scope: repositoryScope,
          references: { kind: 'all' },
          rules: rules.map(({ rule }) => rule),
          label: '',
        };
      case 'project': {
        const scope = checkoutProjectScope.resolve(files, mode.name);
        return {
          scope,
          references: { kind: 'within-project', projects: scope.projects },
          rules: selectProjectRules(rules, scope),
          label: `project ${scope.project.name}, `,
        };
      }
      case 'cross-project':
        return {
          scope: repositoryScope,
          references: { kind: 'cross-project', projects: checkoutProjectScope.list(files) },
          rules: checkRules.crossProject,
          label: 'cross-project links, ',
        };
      case 'staged':
        return {
          scope: repositoryScope,
          references: { kind: 'all' },
          rules: checkRules.perFile[type],
          label: 'staged files, ',
        };
    }
  };
  return {
    check(request, cwd) {
      let summary = 'no repository';
      let newer: PuniNewerRules | undefined;
      const findings = judgeOrDefect(() => {
        const found = checkoutRegistry.locate(cwd);
        const type = request.repo ?? found.type;
        const mode = selectMode(request, type);
        summary = type;
        const { root, registry } = checkoutRegistry.resolve(found, type);
        requirePinReached(registry, latest, programSource.version);
        const pin = registry.rulesVersion;
        const pinned = (all: readonly PuniRepositoryRule[]): readonly PuniRepositoryRule[] => {
          const ids = [...(newer?.ids ?? []), ...listNewer(all, pin)];
          if (ids.length > 0) newer = { pin, ids };
          return all.filter((rule) => appliesAt(rule, pin));
        };
        if (mode.kind === 'commits') {
          const rules = pinned(checkRules.perFile[type]);
          const changes = pinned(checkRules.changes[type]);
          const commits = checkoutFiles.openCommits(root, mode.base, mode.head);
          const count = `${String(commits.length)} ${commits.length === 1 ? 'commit' : 'commits'}`;
          summary = `${type}, commits ${mode.base}..${mode.head}, ${count}, ${countRules([...rules, ...changes])}`;
          return judgeCommits(services, registry, commits, rules, changes, mode);
        }
        const files =
          mode.kind === 'staged' ? checkoutFiles.openStaged(root) : checkoutFiles.open(root, type);
        const { scope, references, rules: all, label } = plan(mode, type, files);
        const rules = pinned(all);
        summary = `${type}, ${label}${countRules(rules)}`;
        const modules = mode.kind === 'staged' ? undefined : services.workflowDeclarations;
        const reading: PuniRuleReading = {
          ...readWhole(services, files, registry, modules),
          scope,
          references,
        };
        return rules.flatMap((rule) => findingsOfRule(rule, reading));
      });
      return { summary, findings: sortedFindings(findings), newer };
    },
  };
}

export function createLatestRules(services: CheckServices): PuniLatestRules {
  const { checkoutRegistry, checkoutFiles, checkRules } = services;
  const rulesVersion = latestRulesVersionOf(listEveryRule(checkRules));
  const judgeType = (
    cwd: string,
    type: PuniRepositoryType,
    texts: PuniUpgradeTexts,
  ): PuniRuleFinding[] =>
    judgeOrDefect(() => {
      const found = checkoutRegistry.locate(cwd);
      const { root, registry } = checkoutRegistry.resolve(found, type);
      const files = checkoutFiles.open(root, type);
      const given = texts[type];
      const readText = (path: string): string =>
        Object.hasOwn(given, path) && files.exists(path)
          ? (given[path] ?? files.readText(path))
          : files.readText(path);
      const reading = readWhole(services, { ...files, readText }, { ...registry, rulesVersion });
      return checkRules.sets[type]
        .map(({ rule }) => rule)
        .filter((rule) => appliesAt(rule, rulesVersion))
        .flatMap((rule) => findingsOfRule(rule, reading));
    });
  return {
    rulesVersion,
    judge(cwd, texts) {
      return {
        'system-state': sortedFindings(judgeType(cwd, 'system-state', texts)),
        'system-records': sortedFindings(judgeType(cwd, 'system-records', texts)),
      };
    },
    holdsRulesOf(section, at) {
      return digestRulesSection(section) === rulesDigestAt(checkRules.agentsRulesDigests, at);
    },
  };
}

export function createRecordsCheck(services: CheckServices): PuniRecordsCheck {
  const { checkoutRegistry, checkoutFiles, programSource, checkRules } = services;
  const latest = latestRulesVersionOf(listEveryRule(checkRules));
  return {
    judge(cwd, root, range) {
      const { registry } = checkoutRegistry.locate(cwd);
      requirePinReached(registry, latest, programSource.version);
      const active = (rule: PuniRepositoryRule) => appliesAt(rule, registry.rulesVersion);
      if (range !== undefined) {
        const commits = checkoutFiles.openCommits(root, range.base, range.head);
        return sortedFindings(
          judgeCommits(
            services,
            registry,
            commits,
            checkRules.perFile['system-records'].filter(active),
            checkRules.changes['system-records'].filter(active),
            { base: range.base, merged: false },
          ),
        );
      }
      const reading = readWhole(services, checkoutFiles.open(root, 'system-records'), registry);
      return sortedFindings(
        checkRules.sets['system-records']
          .filter(({ rule }) => active(rule))
          .flatMap(({ rule }) => findingsOfRule(rule, reading)),
      );
    },
  };
}
