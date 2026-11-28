import { dirname, join } from 'node:path';
import {
  CheckoutRootRefused,
  explainDefect,
  formatRegistry,
  githubUrlPattern,
} from '@puni-monorepo/shared-checkout';
import { type Service, serviceOf } from '@puni-monorepo/shared-service';
import type {
  RepoInitInput,
  RepoInitOutcome,
  RepoInitRequest,
  RepositoryPairSetup,
  RepoRequirements,
} from './contract';
import { RemoteNameRefused, SourceRulesMissing, SourceRulesStale } from './failures';
import { readSourceCheckout } from './source-checkout';
import { fillTemplate, newGitignore, templates } from './templates';

/** A GitHub repository name as `repo init` takes it: GitHub's characters, not starting with `.`. */
const namePattern = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/u;

/** A GitHub owner: letters, digits and hyphens. */
const ownerPattern = /^[A-Za-z0-9-]+$/u;

/**
 * The two remote URLs of the pair `name` under `owner`.
 *
 * @throws RemoteNameRefused when either is not a name GitHub and the registry accept.
 */
function nameRemotes(name: string, owner: string) {
  if (!ownerPattern.test(owner)) {
    throw new RemoteNameRefused({
      details: { option: '--owner', value: owner, form: 'letters, digits and hyphens' },
    });
  }
  const state = `https://github.com/${owner}/${name}`;
  const records = `${state}-records`;
  if (!namePattern.test(name) || !githubUrlPattern.test(state) || !githubUrlPattern.test(records)) {
    throw new RemoteNameRefused({
      details: {
        option: '--name',
        value: name,
        form: 'letters, digits, ".", "_" and "-", not starting with "." nor ending in ".git"',
      },
    });
  }
  return { state, records };
}

/**
 * The {@link RepositoryPairSetup}. The checkout `puni` runs from (the system-state repository of
 * the nearest `puni.json` above `programSource.directory`) gives the rules section, copied byte
 * for byte from its `AGENTS.md`, and the default owner, that of its own system-state remote.
 * `cwd` must be an empty directory but for `.git`, and `../<name>-records` must not exist; both
 * are judged before anything is written. The state side gets `puni.json` registering both
 * repositories and pinning the latest rules epoch, `AGENTS.md`, the `CLAUDE.md` link, `README.md`
 * and `.gitignore`; the records side `AGENTS.md`, the
 * `CLAUDE.md` link and `.gitignore`. Nothing runs git or reaches the network. A refused name or
 * owner, a directory that is not where a new repository may go, or a source checkout holding the
 * rules of an older epoch than the latest, is `refused`; a source
 * checkout that cannot be found or read, or whose `AGENTS.md` has no rules section, is
 * `defective`. Anything else propagates.
 */
export function createRepositoryPairSetup({
  checkoutRegistry,
  checkoutFiles,
  programSource,
  latestRules,
}: Omit<RepoRequirements, 'serviceEnv'>): RepositoryPairSetup {
  const create = (cwd: string, request: RepoInitRequest) => {
    const source = readSourceCheckout({
      checkoutRegistry,
      checkoutFiles,
      programSource,
      latestRules,
    });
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
    records.write('AGENTS.md', fillTemplate(templates.recordsAgents, values));
    records.link('CLAUDE.md', 'AGENTS.md');
    records.write('.gitignore', newGitignore);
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
        if (
          caught instanceof RemoteNameRefused ||
          caught instanceof CheckoutRootRefused ||
          caught instanceof SourceRulesStale
        ) {
          return { kind: 'refused', reason: caught.message };
        }
        if (caught instanceof SourceRulesMissing) {
          return {
            kind: 'defective',
            reason: `${caught.message}; fix: run puni from a checkout whose AGENTS.md holds its rules`,
          };
        }
        const reason = explainDefect(caught);
        if (reason === undefined) throw caught;
        return { kind: 'defective', reason };
      }
    },
  };
}

/** The service `burokrat repo init` runs: it creates the pair from the call's workspace root. */
export function createRepoInitService({
  repositoryPairSetup,
}: {
  readonly repositoryPairSetup: RepositoryPairSetup;
}): Service<RepoInitInput, RepoInitOutcome> {
  return serviceOf('burokrat repo init', (root, input: RepoInitInput) =>
    repositoryPairSetup.init(root, { kind: 'repo init', ...input }),
  );
}
