import { dirname, join } from 'node:path';
import {
  PuniCheckoutRootRefused,
  explainDefect,
  formatRegistry,
  githubUrlPattern,
  recordStatusEpoch,
  recordStatuses,
  recordDirectories,
  recordKindsAt,
} from '@puni-monorepo/shared-checkout';
import type {
  PuniRepoInitRequest,
  PuniRepositoryPairCreator,
  PuniRepoRequirements,
} from './contract';
import { PuniRemoteNameRefused, PuniSourceRulesMissing, PuniSourceRulesStale } from './failures';
import { readSourceCheckout } from './source-checkout';
import { fillTemplate, newGitignore, newRecordsGitignore, templates } from './templates';

/** A GitHub repository name as `repo init` takes it: GitHub's characters, not starting with `.`. */
const namePattern = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/u;

/** A GitHub owner: letters, digits and hyphens. */
const ownerPattern = /^[A-Za-z0-9-]+$/u;

/**
 * The two remote URLs of the pair `name` under `owner`.
 *
 * @throws PuniRemoteNameRefused when either is not a name GitHub and the registry accept.
 */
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

/** The kind directories of `nav/` at the rules epoch `rules`, and what records lie in, as Markdown. */
function listNavDirectories(rules: number): string {
  const directories = recordKindsAt(rules)
    .map((kind) => recordDirectories[kind])
    .filter((directory) => directory.startsWith('nav/'))
    .map((directory) => `\`${directory.slice('nav/'.length)}/\``)
    .join(', ');
  if (rules < recordStatusEpoch) return directories;
  const statuses = recordStatuses.map((status) => `\`${status}/\``).join(', ');
  return `${directories}. A record\n  lies in the directory of its status inside its kind's: ${statuses}`;
}

/**
 * The {@link PuniRepositoryPairCreator}. The program itself gives the rules section, copied byte for
 * byte from the `AGENTS.md` it ships, and the default owner, that of the repository it was built
 * from, so an installed `puni` needs no checkout of its own.
 * `cwd` must be an empty directory but for `.git`, and `../<name>-records` must not exist; both
 * are judged before anything is written. The state side gets `puni.json` registering both
 * repositories and pinning the latest rules epoch, `AGENTS.md`, the `CLAUDE.md` link, `README.md`
 * and `.gitignore`; the records side `AGENTS.md`, the
 * `CLAUDE.md` link and `.gitignore`. Nothing runs git or reaches the network. A refused name or
 * owner, or a directory that is not where a new repository may go, is `refused`; a shipped
 * `AGENTS.md` without the latest epoch's rules is `defective`. Anything else propagates.
 */
export function createRepositoryPairSetup({
  checkoutFiles,
  programSource,
  latestRules,
}: PuniRepoRequirements): PuniRepositoryPairCreator {
  const create = (cwd: string, request: PuniRepoInitRequest) => {
    const source = readSourceCheckout({ programSource, latestRules });
    const remotes = nameRemotes(request.name, request.owner ?? source.owner);
    const recordsRoot = join(dirname(cwd), `${request.name}-records`);
    const state = checkoutFiles.create(cwd, 'system-state', 'empty-directory');
    const records = checkoutFiles.create(recordsRoot, 'system-records', 'absent');
    const hasGit = checkoutFiles.open(cwd, 'system-state').exists('.git');
    const values = { name: request.name, recordsUrl: remotes.records };
    state.write(
      'puni.json',
      `${formatRegistry('system-state', { 'system-state': remotes.state, 'system-records': remotes.records }, latestRules.epoch)}\n`,
    );
    state.write('AGENTS.md', `${fillTemplate(templates.stateAgents, values)}\n${source.rules}`);
    state.link('CLAUDE.md', 'AGENTS.md');
    state.write('README.md', fillTemplate(templates.stateReadme, values));
    state.write('.gitignore', newGitignore);
    records.write(
      'AGENTS.md',
      fillTemplate(templates.recordsAgents, {
        ...values,
        navDirectories: listNavDirectories(latestRules.epoch),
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
        return { kind: 'defective', reason };
      }
    },
  };
}
