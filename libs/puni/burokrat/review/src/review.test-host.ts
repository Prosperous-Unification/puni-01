import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  checkoutModule,
  formatRegistry,
  recordStatusRulesVersion,
} from '@puni-monorepo/shared-checkout';
import { kindRulesVersion, recordsModule } from '@puni-monorepo/shared-records';
import {
  fixtureRemotes,
  nodeHostModule,
  type PuniScratchDirectoryOwner,
  testEnv,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import type { PuniReviewBrief, PuniReviewCommandSignatures } from './contract';
import { burokratReviewModule } from './module';
import { createReviewJournal } from './review-journal.resource';

const rulesVersion = Math.max(recordStatusRulesVersion, kindRulesVersion('finding'));

// Git without the host's own configuration, so a signing or hook setting there changes no fixture.
const isolatedGit = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' };
const identity = ['-c', 'user.name=t', '-c', 'user.email=t@t'];

// Runs git in `directory` and answers its trimmed output; a failed run throws naming its arguments.
function git(directory: string, ...args: string[]): string {
  const child = Bun.spawnSync(['git', ...args], {
    cwd: directory,
    env: { ...process.env, ...isolatedGit },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (child.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${child.stderr.toString()}`);
  return child.stdout.toString().trim();
}

// A records checkout at `root`, as `puni` finds one beside a code checkout.
function createRecordsCheckout(root: string): void {
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(root, 'AGENTS.md'),
    '---\npuni-doc-type: agents\n---\n\n# records\n\nIdeas lie in `ideas/`.\n',
  );
  symlinkSync('AGENTS.md', join(root, 'CLAUDE.md'));
  git(root, 'init', '-q');
}

const request = {
  subject: 'Agent-facing diagnostics',
  instruction: 'Check command failures.',
  criteria: [{ id: 'clarity', goal: 'Make diagnostics actionable.' }],
};

interface PuniTestReviewCall {
  // The workflow run the call is made under; a bare command's call has none.
  readonly runId?: string;
  // The working directory the call is made in; the code checkout when absent.
  readonly cwd?: string;
}

/**
 * A scratch `parent` holding a committed code checkout `root` and its records checkout `records`
 * beside it, the review module built over them, and calls into its services as a workflow run
 * makes them when `runId` is given, else as a bare command does.
 */
export function openReviewHost(scratch: PuniScratchDirectoryOwner) {
  const parent = scratch.createDirectory('puni-review-');
  const root = join(parent, 'demo');
  writeRepositoryFile(
    root,
    'puni.json',
    formatRegistry('system-state', fixtureRemotes, rulesVersion),
  );
  git(root, 'init', '-q');
  git(root, 'add', '-A');
  git(root, ...identity, 'commit', '-qm', 'state');
  const records = join(parent, 'demo-records');
  createRecordsCheckout(records);
  const container = DiBag.createBuilder()
    .withInstalledModules([nodeHostModule, checkoutModule, recordsModule, burokratReviewModule])
    .withServices({
      remoteRecords: () => ({
        read: (): never => {
          throw new Error('a local filing needs no remote');
        },
      }),
    })
    .buildContainer();
  const services = container.resolve('burokratReviewServices');
  const envOf = ({ runId, cwd }: PuniTestReviewCall) =>
    testEnv(
      cwd ?? root,
      runId === undefined
        ? {}
        : {
            run: {
              runId,
              workflow: 'review',
              definitionDigest: 'd'.repeat(64),
              startedAt: '2031-04-05T06:07:08.000Z',
            },
          },
    );
  async function call<Name extends keyof PuniReviewCommandSignatures>(
    name: Name,
    input: PuniReviewCommandSignatures[Name]['input'],
    made: PuniTestReviewCall,
  ): Promise<PuniReviewCommandSignatures[Name]['output']> {
    return (await services[name].run({ input, env: envOf(made) })).output;
  }
  return {
    parent,
    root,
    records,
    reviewJournal: createReviewJournal({ fileSystem: container.resolve('fileSystem') }),
    recordsCatalog: container.resolve('recordsCatalog'),
    checkoutFiles: container.resolve('checkoutFiles'),
    checkoutRegistry: container.resolve('checkoutRegistry'),
    workingTreeDigest: container.resolve('workingTreeDigest'),
    // A commit review's brief of `root`'s HEAD, as a bare start journals it.
    brief: (): PuniReviewBrief => ({
      ...request,
      root,
      commit: git(root, 'rev-parse', 'HEAD'),
      maxRuns: 5,
    }),
    git,
    // Starts a review journaled at `state`: of the working tree when `workingTree` is set, else of HEAD.
    start: (
      state: string,
      {
        workingTree = false,
        ...made
      }: PuniTestReviewCall & { readonly workingTree?: boolean } = {},
    ) => call('burokrat review start', { state, requested: { ...request, workingTree } }, made),
    // Completes the review journaled at `state` with two discovery runs that find nothing.
    async complete(state: string, made: PuniTestReviewCall = {}) {
      for (const run of [1, 2]) {
        await call(
          'burokrat review submit',
          { state, response: { kind: 'discover', run, candidates: [] } },
          made,
        );
      }
    },
    // Files the review at `state`; `completed` files it as the review workflow does.
    file: (
      state: string,
      {
        title = 'A review',
        completed,
        ...made
      }: PuniTestReviewCall & {
        readonly title?: string;
        readonly completed?: PuniReviewCommandSignatures['burokrat review file']['input']['completed'];
      } = {},
    ) =>
      call(
        'burokrat review file',
        { state, title, topics: 'review', summary: 'Check it.', completed },
        made,
      ),
    close: () => container.close(),
  };
}

export type PuniTestReviewHost = ReturnType<typeof openReviewHost>;
