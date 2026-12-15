import { cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkoutModule, formatRegistry } from '@puni-monorepo/shared-checkout';
import type { PuniRecordsCheck } from '@puni-monorepo/shared-records';
import { credentialShapes, type PuniRuleFinding } from '@puni-monorepo/shared-failures';
import { acceptedForm2Digest } from '@puni-monorepo/shared-plan';
import {
  type PuniPlanForm2,
  type PuniPlanForm2Draft,
  type PuniRecordRef,
  recordsModule,
  referToRecord,
  type PuniRecordCandidate,
  type PuniRecordFileInput,
  type PuniRecordsRepository,
} from '@puni-monorepo/shared-records';
import {
  fixtureRemotes,
  nodeHostModule,
  type PuniScratchDirectoryOwner,
  testEnv,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import { sha256 } from '@puni-monorepo/shared-workflow';
import { DiBag } from 'di-bag';
import { burokratRecordModule } from './module';

const at = '2031-04-05T06:07:08.000Z';
const hash = 'a'.repeat(64);

const isolated = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' };

export function plain(directory: string, ...args: string[]): string {
  const child = Bun.spawnSync(['git', ...args], {
    cwd: directory,
    env: { ...process.env, ...isolated },
    stderr: 'pipe',
  });
  if (child.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${child.stderr.toString()}`);
  return child.stdout.toString().trim();
}

export const planA = 'nav/plans/2031-04-01-a.md';
export const planB = 'nav/plans/2031-04-01-b.md';
export const planC = 'nav/plans/2031-04-01-c.md';

export function recordText(path: string, document?: object, extra = ''): string {
  const [, directory = '', name = ''] = path.split('/');
  const body =
    document === undefined
      ? '# Old\n'
      : `# New\n\n\`\`\`json puni-data\n${JSON.stringify(document)}\n\`\`\`\n`;
  return `---\npuni-doc-type: record\nkind: ${directory.slice(0, -1)}\ntitle: ${name}\ndate: ${name.slice(0, 10)}\ncommit: abc1234\ntopics: fixtures\nsummary: A fixture.\n${extra}---\n\n${body}`;
}

const run = (id: string) => ({ id, startedAt: at, endedAt: at });

const values = { title: 'A title', topics: 'fixtures', summary: 'What it says.' };
const by = { kind: 'person', id: 'owner' } as const;

const reviewStamp = {
  id: 'S1',
  node: 'review',
  startedAt: at,
  endedAt: at,
  actor: by,
  host: 'a-host',
  puni: '1.0.0',
  head: 'abc1234',
  tree: hash,
  made: { kind: 'handedOut' },
  refusals: [],
} as const;

export function plan(
  id: string,
  replaces: readonly PuniRecordRef[],
  digest?: string,
): Extract<PuniPlanForm2, { readonly outcome: 'accepted' }> {
  const work: PuniPlanForm2Draft = {
    record: values,
    ...{ goal: 'Do it.', steps: [], dispositions: [], workItems: [] },
    estimating: {
      ...{ method: 'pert', rounding: 'exact', depReach: 'whole-item' },
      pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
    },
    scope: { includes: ['It.'], leavesOut: [] },
    design: {
      ...{ overview: 'It.', requirements: [], components: [] },
      ...{ interfaces: [], risks: [], leftOut: [] },
    },
    finalReview: { id: 'code-quality', version: '1' },
    mayMerge: false,
  };
  const bound = { replaces, reshaped: false, size: 'normal' } as const;
  const made = digest ?? acceptedForm2Digest({ plan: work, points: [], ...bound });
  return {
    ...{ schema: 'puni.plan/6', revision: 1, ...bound },
    run: { ...run(id), workflow: 'plan', definitionDigest: hash },
    settings: {},
    rounds: [reviewStamp],
    reviews: [{ digest: made, verdict: 'accept', by, at }],
    ...{ points: [], confidence: 1 },
    calibration: { brier: { score: null, of: 0 }, recommended: { hits: 0, of: 0 } },
    outcome: 'accepted',
    acceptance: { kind: 'owner', digest: made, by },
    plan: work,
  };
}

export type PuniFakeGitInterceptor = (args: readonly string[], make: () => GitAnswer) => GitAnswer;

interface GitAnswer {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

const texts: Record<string, string> = {
  [planA]: recordText(planA),
  [planB]: recordText(planB),
  [planC]: recordText(planC),
};
const refTo = (path: string) => referToRecord(path, texts[path] ?? '');

/** As the records check finds them: a credential in a file under `dash/` of the tree `checked`. */
function listCredentials(checked: string): readonly PuniRuleFinding[] {
  const paths = plain(checked, 'ls-files', '--', 'dash').split('\n').filter(Boolean);
  return paths.flatMap((path) => {
    const text = readFileSync(join(checked, path), 'utf8');
    const shape = credentialShapes.find(({ pattern }) => pattern.test(text));
    if (shape === undefined) return [];
    const message = `holds ${shape.name}`;
    return [{ rule: 'records.secrets', path, message, remedy: 'take it out' }];
  });
}

export function buildCandidateTemplate(scratch: PuniScratchDirectoryOwner): string {
  const parent = scratch.createDirectory('puni-candidates-');
  const remote = join(parent, 'remote.git');
  const registry = formatRegistry('system-state', fixtureRemotes, 6);
  writeRepositoryFile(join(parent, 'demo'), 'puni.json', registry);
  plain(parent, 'init', '-q', '--bare', '-b', 'trunk', remote);
  const clone = (path: string) => {
    plain(parent, 'clone', '-q', remote, path);
    plain(path, 'config', 'user.name', 't');
    plain(path, 'config', 'user.email', 't@t');
  };
  const other = join(parent, 'other');
  clone(other);
  for (const [path, text] of Object.entries(texts)) writeRepositoryFile(other, path, text);
  plain(other, 'add', '-A');
  plain(other, 'commit', '-q', '-m', 'first');
  plain(other, 'push', '-q', 'origin', 'HEAD:trunk');
  clone(join(parent, 'demo-records'));
  return parent;
}

export function openCandidates(scratch: PuniScratchDirectoryOwner, template: string) {
  const parent = scratch.createDirectory('puni-candidates-');
  cpSync(template, parent, { recursive: true, verbatimSymlinks: true });
  const state = join(parent, 'demo');
  const root = join(parent, 'demo-records');
  const other = join(parent, 'other');
  const remote = join(parent, 'remote.git');
  for (const path of [root, other]) {
    const text = readFileSync(join(path, '.git', 'config'), 'utf8');
    writeRepositoryFile(path, '.git/config', text.replace(template, parent));
  }
  const pushOther = (changes: Readonly<Record<string, string>>): string => {
    plain(other, 'pull', '-q', '--ff-only', 'origin', 'trunk');
    for (const [path, text] of Object.entries(changes)) writeRepositoryFile(other, path, text);
    plain(other, 'add', '-A');
    plain(other, 'commit', '-q', '-m', 'other');
    plain(other, 'push', '-q', 'origin', 'HEAD:trunk');
    return plain(other, 'rev-parse', 'HEAD');
  };

  let hook: PuniFakeGitInterceptor = (_args, make) => make();
  const findings: PuniRuleFinding[] = [];
  const container = DiBag.createBuilder()
    .withInstalledModules([nodeHostModule, checkoutModule, recordsModule, burokratRecordModule])
    .withServices({
      recordsCheck: () => ({
        judge: ((_cwd, checked, range) => {
          plain(checked, 'rev-parse', 'HEAD');
          return range === undefined ? [...findings, ...listCredentials(checked)] : [];
        }) satisfies PuniRecordsCheck['judge'],
      }),
    })
    .buildContainer();
  const runner = container.resolve('processRunner');
  const hooked: typeof runner = {
    ...runner,
    run(argv, { cwd, env }) {
      const make = () => {
        const made = runner.run(argv, { cwd, env: { ...isolated, ...env } });
        if (made.kind === 'unstarted') throw new Error(made.reason);
        return made;
      };
      return { kind: 'exited', ...hook(argv.slice(1), make) };
    },
  };
  const tested = container.createIndependentContainer(['processRunner'], {
    processRunner: DiBag.providerWithLifetime({
      provider: () => hooked,
      lifetime: 'singleton:one-per-container-tree',
    }),
  });
  const services = tested.resolve('burokratCandidateServices');
  const env = testEnv(state);
  const repository: PuniRecordsRepository = {
    root,
    remote: 'origin',
    branch: 'trunk',
    destination: sha256(remote),
  };
  return {
    state,
    root,
    other,
    remote,
    repository,
    remoteRecords: tested.resolve('remoteRecords'),
    findings,
    refTo,
    pushOther,
    onGit: (next: PuniFakeGitInterceptor) => {
      hook = next;
    },
    requestOf: (
      document: PuniRecordFileInput['document'],
      predecessors: readonly PuniRecordRef[] = [],
      changes: Partial<PuniRecordFileInput> = {},
    ): PuniRecordFileInput => ({
      repository,
      date: '2031-04-05',
      title: 'New thing',
      topics: 'fixtures',
      summary: 'A new thing.',
      commit: 'abc1234',
      body: '# New thing\n',
      document,
      predecessors,
      ...changes,
    }),
    current: async (kind: 'plan', at = repository, run = 'run-one') => {
      const input = { repository: at, run, kind };
      return (await services['burokrat record current'].run({ input, env })).output;
    },
    file: async (request: PuniRecordFileInput, from = env) =>
      (await services['burokrat record file'].run({ input: request, env: from })).output,
    check: async (candidate: PuniRecordCandidate, from = env) =>
      (await services['burokrat record check'].run({ input: candidate, env: from })).output,
    publish: async (candidate: PuniRecordCandidate, from = env) =>
      (await services['burokrat record publish'].run({ input: candidate, env: from })).output,
    tip: () => plain(remote, 'rev-parse', 'refs/heads/trunk'),
    held: (path: string) => `${plain(remote, 'show', `refs/heads/trunk:${path}`)}\n`,
    listed: (directory: string) =>
      plain(remote, 'ls-tree', '--name-only', 'refs/heads/trunk', `nav/${directory}/`).split('\n'),
    worktrees: () =>
      plain(root, 'worktree', 'list', '--porcelain')
        .split('\n')
        .filter((line) => line.startsWith('worktree ') && line !== `worktree ${root}`),
    async close() {
      await tested.close();
      await container.close();
    },
  };
}

export type PuniTestCandidateHost = ReturnType<typeof openCandidates>;
