import { cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkoutModule, formatRegistry } from '@puni-monorepo/shared-checkout';
import { digestOfDraft } from '@puni-monorepo/shared-drafting';
import { reviewedIntent } from '@puni-monorepo/shared-intent';
import { inspectSettings } from '@puni-monorepo/shared-planning';
import type { PuniRuleFinding } from '@puni-monorepo/shared-failures';
import {
  type PuniInspectionDocument,
  type PuniIntentDocument,
  type PuniPlanDocument,
  type PuniRecordRef,
  recordsModule,
  referToRecord,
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
import type {
  PuniRecordCandidate,
  PuniRecordCandidateRequest,
  PuniRecordsRepository,
} from './contract';
import { burokratRecordModule } from './module';

const at = '2031-04-05T06:07:08.000Z';
const hash = 'a'.repeat(64);

/** Puts the host's git configuration and language out of reach. */
const isolated = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' };

/** What git printed for `args` in `directory`; a failure of it fails the test. */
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
export const inspected = 'nav/inspections/2031-04-02-inspected.md';
export const intended = 'nav/intents/2031-04-03-intended.md';

/** A record at `path` holding `document`, or a legacy body. */
export function recordText(path: string, document?: object, extra = ''): string {
  const [, directory = '', name = ''] = path.split('/');
  const body =
    document === undefined
      ? '# Old\n'
      : `# New\n\n\`\`\`json puni-data\n${JSON.stringify(document)}\n\`\`\`\n`;
  return `---\npuni-doc-type: record\nkind: ${directory.slice(0, -1)}\ntitle: ${name}\ndate: ${name.slice(0, 10)}\ncommit: abc1234\ntopics: fixtures\nsummary: A fixture.\n${extra}---\n\n${body}`;
}

const run = (id: string) => ({ id, startedAt: at, endedAt: at });

/** The default settings of an inspection, as its document keeps them. */
const settings = {
  source: 'default',
  commit: null,
  digest: hash,
  overrides: {},
  values: inspectSettings.defaults,
};

/** An inspection of the run `id`, concluded and by its evidence unless `changes` say otherwise. */
export function inspection(
  id: string,
  changes: Partial<PuniInspectionDocument> = {},
): PuniInspectionDocument {
  return {
    schema: 'puni.inspection/1',
    revision: 1,
    run: run(id),
    goal: 'Do it.',
    commit: 'abc1234',
    tree: hash,
    settings,
    supersedes: [],
    reconciles: [],
    facts: [],
    questions: [],
    tickets: [{ number: 1, at, seed: 0, shown: [] }],
    answers: [],
    notices: [],
    reassessments: [],
    rounds: [],
    stamps: [],
    leftRounds: [],
    assumptions: [],
    groups: [],
    calibration: {
      brier: { score: null, of: 0 },
      audited: { hits: 0, of: 0 },
      unaudited: { hits: 0, of: 0 },
    },
    direction: 'This way.',
    decision: { by: 'owner', verdict: 'proceed', reason: 'It is clear.', ticket: 1 },
    outcome: 'concluded',
    ...changes,
  };
}

const values = { title: 'A title', topics: 'fixtures', summary: 'What it says.' };
const by = { kind: 'person', id: 'owner' } as const;
const acceptance = { kind: 'owner', digest: hash, by } as const;

const intentDraft = {
  record: values,
  problem: 'It is missing.',
  outcome: 'It is there.',
  requirements: [],
  nonGoals: [],
  constraints: [],
  design: { overview: 'Simple.', components: [], interfaces: [], decisions: [] },
  risks: [],
  assumptions: [],
};

/** The stamp of a review handed out to the owner. */
export const reviewStamp = {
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

/** An accepted intent of the run `id`, derived from the fixture inspection, that replaces `replaces`. */
export function intent(
  id: string,
  derivedFrom: PuniRecordRef,
  replaces: readonly PuniRecordRef[],
): Extract<PuniIntentDocument, { outcome: 'accepted' }> {
  const digest = digestOfDraft(reviewedIntent({ derivedFrom, replaces }, intentDraft));
  return {
    schema: 'puni.intent/1',
    revision: 1,
    run: run(id),
    derivedFrom,
    replaces,
    goal: 'Do it.',
    direction: 'This way.',
    settings: {},
    rounds: [reviewStamp],
    reviews: [{ digest, verdict: 'accept', by, at }],
    basis: [],
    outcome: 'accepted',
    acceptance: { ...acceptance, digest },
    intent: intentDraft,
  };
}

/** An accepted plan of the run `id`, derived from the fixture intent, that replaces `replaces`. */
export function plan(
  id: string,
  derivedFrom: PuniRecordRef,
  replaces: readonly PuniRecordRef[],
): PuniPlanDocument {
  return {
    schema: 'puni.plan/1',
    revision: 1,
    run: run(id),
    derivedFrom,
    replaces,
    settings: {},
    rounds: [],
    reviews: [],
    unchecked: [],
    stress: 'off',
    outcome: 'accepted',
    acceptance,
    plan: {
      record: values,
      goal: 'Do it.',
      steps: [],
      estimating: {
        method: 'pert',
        pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
        rounding: 'exact',
        depReach: 'whole-item',
      },
      workItems: [],
      dispositions: [],
      openQuestions: [],
    },
  };
}

/** What git answers in place of a run of it, given a way to make that run. */
export type PuniGitHook = (args: readonly string[], make: () => GitAnswer) => GitAnswer;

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
texts[inspected] = recordText(inspected, inspection('old-inspection'));
texts[intended] = recordText(
  intended,
  intent('old-intent', refTo(inspected), [refTo(planA), refTo(planB)]),
);

/**
 * A pair pinned at rules epoch 6 whose records repository is a clone of a bare remote, `trunk` its
 * default branch, with three plans, an inspection and an intent on it; and another clone of the
 * remote: the directory that holds them, for {@link openCandidates} to copy.
 */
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

/**
 * A copy of `template`, and the candidate services, whose every run of git passes a hook. The
 * records check finds what `findings` holds.
 */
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
  /** Commits `changes` in the other clone and pushes it, answering the commit. */
  const pushOther = (changes: Readonly<Record<string, string>>): string => {
    plain(other, 'pull', '-q', '--ff-only', 'origin', 'trunk');
    for (const [path, text] of Object.entries(changes)) writeRepositoryFile(other, path, text);
    plain(other, 'add', '-A');
    plain(other, 'commit', '-q', '-m', 'other');
    plain(other, 'push', '-q', 'origin', 'HEAD:trunk');
    return plain(other, 'rev-parse', 'HEAD');
  };

  let hook: PuniGitHook = (_args, make) => make();
  const findings: PuniRuleFinding[] = [];
  const container = DiBag.createBuilder()
    .withInstalledModules([nodeHostModule, checkoutModule, recordsModule, burokratRecordModule])
    .withServices({
      recordsCheck: () => ({
        judge: (_cwd: string, checked: string): readonly PuniRuleFinding[] => {
          plain(checked, 'rev-parse', 'HEAD');
          return findings;
        },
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
    /** The records of the remote, read with the same git. */
    remoteRecords: tested.resolve('remoteRecords'),
    findings,
    refTo,
    pushOther,
    /** Sets what every later run of git passes. */
    onGit: (next: PuniGitHook) => {
      hook = next;
    },
    requestOf: (
      document: PuniRecordCandidateRequest['document'],
      predecessors: readonly PuniRecordRef[] = [],
      changes: Partial<PuniRecordCandidateRequest> = {},
    ): PuniRecordCandidateRequest => ({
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
    current: async (kind: 'plan' | 'inspection', at = repository, run = 'run-one') => {
      const input = { repository: at, run, kind };
      return (await services['burokrat record current'].run({ input, env })).output;
    },
    input: async (kind: 'inspection' | 'intent', path: string) => {
      const input = { repository, run: 'run-one', kind, path };
      return (await services['burokrat record input'].run({ input, env })).output;
    },
    claims: async (
      claims: readonly PuniRecordRef[],
      predecessors: readonly PuniRecordRef[] = [],
    ) => {
      const input = { repository, run: 'run-one', claims, predecessors };
      return (await services['burokrat record claims'].run({ input, env })).output.conflicts;
    },
    file: async (request: PuniRecordCandidateRequest, from = env) =>
      (await services['burokrat record file'].run({ input: request, env: from })).output,
    check: async (candidate: PuniRecordCandidate) =>
      (await services['burokrat record check'].run({ input: candidate, env })).output,
    publish: async (candidate: PuniRecordCandidate) =>
      (await services['burokrat record publish'].run({ input: candidate, env })).output,
    /** The tip of the remote. */
    tip: () => plain(remote, 'rev-parse', 'refs/heads/trunk'),
    /** The text the remote holds at `path`. */
    held: (path: string) => `${plain(remote, 'show', `refs/heads/trunk:${path}`)}\n`,
    /** The paths the remote holds in the directory of `kind`. */
    listed: (directory: string) =>
      plain(remote, 'ls-tree', '--name-only', 'refs/heads/trunk', `nav/${directory}/`).split('\n'),
    /** The worktrees of the shared checkout, but itself. */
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

/** What {@link openCandidates} gives. */
export type PuniCandidateHost = ReturnType<typeof openCandidates>;
