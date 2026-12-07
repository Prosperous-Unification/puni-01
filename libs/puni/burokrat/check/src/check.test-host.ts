import {
  type PuniCheckScope,
  checkoutModule,
  openSourceRegistry,
  repositoryScope,
  type PuniSourceRegistry,
} from '@puni-monorepo/shared-checkout';
import { type PuniNxExports, nxModule } from '@puni-monorepo/shared-nx';
import { type PuniTypescriptExports, typescriptModule } from '@puni-monorepo/shared-typescript';
import type { PuniCommandBrief } from '@puni-monorepo/shared-command';
import { recordsModule } from '@puni-monorepo/shared-records';
import {
  type PuniTestCliCommandRun,
  type PuniMemoryHost,
  nodeHostModule,
  runTestCliCommand,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import { createCheckServices } from './check-services.feature';
import type { PuniCheckInput } from './contract';
import {
  findingsOfRule,
  type PuniCheckRules,
  type PuniRuleFinding,
  type PuniReferenceReach,
  type PuniRepositoryRule,
} from './finding';
import { checkCommandBindings } from './group';
import {
  createLatestRules,
  createRecordsCheck,
  createRepositoryCheck,
} from './repository-check.feature';
import { fixtureAgentsRulesDigest, fixtureCommands } from './repository-pair.test-host';
import { checkRules } from './rule-set.rule';
import { pinAgentsRules } from './rules/entry.rule';

export function fixtureCheckRules(
  digests: Readonly<Record<number, string>> = { 1: fixtureAgentsRulesDigest },
): PuniCheckRules {
  const state = checkRules.sets['system-state'].filter(({ rule }) => rule.id !== 'agents.rules');
  return {
    ...checkRules,
    sets: {
      ...checkRules.sets,
      'system-state': [
        ...state,
        ...pinAgentsRules(digests).map((rule) => ({ level: 'repository' as const, rule })),
      ],
    },
    agentsRulesDigests: digests,
  };
}

const fixtureRules = fixtureCheckRules();

export const fixtureRuleSets = fixtureRules.sets;

function findAgentsRule(): PuniRepositoryRule {
  const found = fixtureRuleSets['system-state'].find(({ rule }) => rule.id === 'agents.rules');
  if (found === undefined) throw new Error('the fixture rule set has no agents.rules');
  return found.rule;
}

export const fixtureAgentsKeepRules: PuniRepositoryRule = findAgentsRule();

export type PuniTestCheckRun = PuniTestCliCommandRun;

export const fixtureVersion = '9.8.7';

export function openCheckHost(
  memory?: PuniMemoryHost['providers'],
  commands: readonly PuniCommandBrief[] = fixtureCommands,
  rules: PuniCheckRules = fixtureRules,
) {
  const machine = DiBag.createBuilder()
    .withInstalledModules([
      nodeHostModule,
      checkoutModule,
      recordsModule,
      nxModule,
      typescriptModule,
    ])
    .withServices({
      commandCatalog: () => ({ list: () => commands }),
      programSource: () => ({ version: fixtureVersion, agents: '', owner: 'acme' }),
      projectSources: ({ nxProjectSource }: PuniNxExports) => [nxProjectSource],
      sourceReaders: ({ typescriptSourceReaders }: PuniTypescriptExports) =>
        typescriptSourceReaders,
    })
    .withServices({ checkRules: () => rules })
    .withServices({
      repositoryCheck: createRepositoryCheck,
      latestRules: createLatestRules,
      recordsCheck: createRecordsCheck,
    })
    .withServices({ burokratCheckServices: createCheckServices })
    .buildContainer();
  const independent =
    memory === undefined
      ? undefined
      : machine.createIndependentContainer(['fileSystem', 'git', 'processRunner'], memory);
  const container = independent ?? machine;
  return {
    container,
    judge(
      rule: PuniRepositoryRule,
      root: string,
      registryRoot: string = root,
      scope: PuniCheckScope = repositoryScope,
      references: PuniReferenceReach = scope.kind === 'repository'
        ? { kind: 'all' }
        : { kind: 'within-project', projects: scope.projects },
      sources: PuniSourceRegistry = openSourceRegistry(container.resolve('sourceReaders')),
    ): PuniRuleFinding[] {
      const located = container.resolve('checkoutRegistry').locate(registryRoot);
      const type = root === located.root ? located.type : 'system-records';
      return findingsOfRule(rule, {
        files: container.resolve('checkoutFiles').open(root, type),
        registry: located.registry,
        commands,
        scope,
        references,
        projectSources: container.resolve('projectSources'),
        sources,
        records: container.resolve('recordsCatalog'),
        workflowDeclarations: container.resolve('workflowDeclarations'),
      });
    },
    runCheck(request: PuniCheckInput, cwd: string): Promise<PuniTestCheckRun> {
      return runTestCliCommand(
        { commands: checkCommandBindings, services: container.resolve('burokratCheckServices') },
        'burokrat check',
        { kind: 'burokrat check', ...request },
        cwd,
      );
    },
    async close() {
      if (container !== machine) await container.close();
      await machine.close();
    },
  };
}

export type PuniTestFindingWithoutRemedy = Omit<PuniRuleFinding, 'remedy'>;

export function dropRemedies(findings: readonly PuniRuleFinding[]): PuniTestFindingWithoutRemedy[] {
  return findings.map(({ rule, path, message }) => ({ rule, path, message }));
}

export type PuniTestCheckHost = ReturnType<typeof openCheckHost>;
