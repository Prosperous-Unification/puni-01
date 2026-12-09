import { dirname, join } from 'node:path';
import {
  PuniCheckoutRootRefused,
  explainDefect,
  formatRegistry,
  githubUrlPattern,
  recordStatusRulesVersion,
  recordStatuses,
  recordDirectories,
  recordKindsAt,
  ideaSections,
} from '@puni-monorepo/shared-checkout';
import type {
  PuniRepoInitInput,
  PuniRepositoryPairCreator,
  PuniRepoRequirements,
} from './contract';
import { PuniRemoteNameRefused, PuniSourceRulesMissing, PuniSourceRulesStale } from './failures';
import { readSourceCheckout } from './source-checkout';
import { fillTemplate, newGitignore, newRecordsGitignore, templates } from './templates';

const namePattern = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/u;

const ownerPattern = /^[A-Za-z0-9-]+$/u;

function nameRemotes(name: string, owner: string) {
  if (!ownerPattern.test(owner)) {
    throw new PuniRemoteNameRefused({
      details: { option: '--owner', value: owner, form: 'letters, digits and hyphens' },
    });
  }
  const state = `https://github.com/${owner}/${name}`;
  const records = `${state}-records`;
  if (!namePattern.test(name) || !githubUrlPattern.test(state) || !githubUrlPattern.test(records)) {
    throw new PuniRemoteNameRefused({
      details: {
        option: '--name',
        value: name,
        form: 'letters, digits, ".", "_" and "-", not starting with "." nor ending in ".git"',
      },
    });
  }
  return { state, records };
}

function listNavDirectories(rules: number): string {
  const kinds = recordKindsAt(rules);
  const directories = kinds
    .map((kind) => recordDirectories[kind])
    .filter((directory) => directory.startsWith('nav/'))
    .map((directory) => `\`${directory.slice('nav/'.length)}/\``)
    .join(', ');
  const ideas = kinds.includes('idea')
    ? `. An idea is kept for later, and says\n  ${ideaSections.map((section) => `"${section}"`).join(', ')}`
    : '';
  if (rules < recordStatusRulesVersion) return `${directories}${ideas}`;
  const statuses = recordStatuses.map((status) => `\`${status}/\``).join(', ');
  return `${directories}${ideas}. A record\n  lies in the directory of its status inside its kind's: ${statuses}`;
}

/** Runs no git and reaches no network; judges both directories before writing anything. */
export function createRepositoryPairSetup({
  checkoutFiles,
  programSource,
  latestRules,
}: PuniRepoRequirements): PuniRepositoryPairCreator {
  const create = (cwd: string, request: PuniRepoInitInput) => {
    const source = readSourceCheckout({ programSource, latestRules });
    const remotes = nameRemotes(request.name, request.owner ?? source.owner);
    const recordsRoot = join(dirname(cwd), `${request.name}-records`);
    const state = checkoutFiles.create(cwd, 'system-state', 'empty-directory');
    const records = checkoutFiles.create(recordsRoot, 'system-records', 'absent');
    const hasGit = checkoutFiles.open(cwd, 'system-state').exists('.git');
    const values = { name: request.name, recordsUrl: remotes.records };
    state.write(
      'puni.json',
      `${formatRegistry('system-state', { 'system-state': remotes.state, 'system-records': remotes.records }, latestRules.rulesVersion)}\n`,
    );
    state.write('AGENTS.md', `${fillTemplate(templates.stateAgents, values)}\n${source.rules}`);
    state.link('CLAUDE.md', 'AGENTS.md');
    state.write('README.md', fillTemplate(templates.stateReadme, values));
    state.write('.gitignore', newGitignore);
    records.write(
      'AGENTS.md',
      fillTemplate(templates.recordsAgents, {
        ...values,
        navDirectories: listNavDirectories(latestRules.rulesVersion),
      }),
    );
    records.link('CLAUDE.md', 'AGENTS.md');
    records.write('.gitignore', newRecordsGitignore);
    return {
      kind: 'created',
      state: { root: cwd, url: remotes.state, hasGit },
      records: { root: recordsRoot, url: remotes.records, hasGit: false },
    } as const;
  };
  return {
    init(cwd, request) {
      try {
        return create(cwd, request);
      } catch (caught) {
        if (caught instanceof PuniRemoteNameRefused || caught instanceof PuniCheckoutRootRefused) {
          return { kind: 'refused', reason: caught.message };
        }
        if (caught instanceof PuniSourceRulesStale)
          return { kind: 'defective', reason: caught.message };
        if (caught instanceof PuniSourceRulesMissing) {
          return {
            kind: 'defective',
            reason: `${caught.message}; fix: build puni from a checkout whose AGENTS.md holds its rules`,
          };
        }
        const reason = explainDefect(caught);
        if (reason === undefined) throw caught;
        return { kind: 'defective', reason, cause: caught };
      }
    },
  };
}
