import { equal } from 'node:assert/strict';
import { cpSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRunSandboxes, createRunStores } from '@puni-monorepo/shared-adapters';
import {
  formatRegistry,
  recordDirectories,
  recordStatusEpoch,
  statusDirectory,
} from '@puni-monorepo/shared-checkout';
import type { PuniRuleFinding } from '@puni-monorepo/shared-failures';
import {
  fixtureRemotes,
  performingHost,
  runGit,
  type PuniScratchDirectoryOwner,
  writeProject,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import type { PuniRunStores } from '@puni-monorepo/shared-ports';
import type {
  PuniAgentAdapter,
  PuniAgentAdapterEntry,
  PuniAdapterRoundRequest,
  PuniSessionHandle,
  PuniWorkflowAnswer,
} from '@puni-monorepo/shared-workflow';
import { DiBag } from 'di-bag';
import { createPuniContainer, type PuniContainer, puniHostOf } from './composition';
import { runPuni } from './main';
import { stampedRecord } from './stamped-record.test-host';

/** The file names of the two plans the fixture records repository holds. */
const seeds = { planA: '2031-04-01-a.md', planB: '2031-04-01-b.md' } as const;

/**
 * Where the fixture records repository pinned at rules epoch `rules` holds the plan `seed`:
 * directly under `nav/plans` below {@link recordStatusEpoch}, as a legacy record, and from it in
 * the directory of its status, `040-completed`.
 */
export function seedAt(seed: keyof typeof seeds, rules: number): string {
  const directory =
    rules < recordStatusEpoch ? recordDirectories.plan : statusDirectory('plan', '040-completed');
  return `${directory}/${seeds[seed]}`;
}

/** What git printed for `args` in `directory`, whatever the host's own configuration. */
export function plain(directory: string, ...args: string[]): string {
  const child = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd: directory,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' },
    stderr: 'pipe',
  });
  equal(child.exitCode, 0, `git ${args.join(' ')}: ${child.stderr.toString()}`);
  return child.stdout.toString().trim();
}

/** The text of the legacy plan at `path`. */
export const legacy = (path: string) =>
  `---\npuni-doc-type: record\nkind: plan\ntitle: Old\ndate: 2031-04-01\ncommit: abc1234\ntopics: fixtures\nsummary: A fixture.\n---\n\n# ${path}\n`;

/**
 * A pair pinned at rules epoch `rules`, each a clone of a bare remote of its own with the default
 * branch `trunk`, its identity in its own configuration, with the `extra` files by their paths: the directory that holds them.
 */
export function buildPairTemplate(
  scratch: PuniScratchDirectoryOwner,
  rules = 6,
  extra: {
    readonly state?: Readonly<Record<string, string>>;
    readonly records?: Readonly<Record<string, string>>;
  } = {},
): string {
  const parent = scratch.createDirectory('puni-pair-');
  const state = join(parent, 'demo');
  const records = join(parent, 'demo-records');
  const registry = formatRegistry(
    'system-state',
    fixtureRemotes,
    rules,
    new Map([['app', 'changing the app']]),
  );
  for (const root of [state, records]) plain(parent, 'init', '-q', '-b', 'trunk', root);
  writeRepositoryFile(state, 'puni.json', registry);
  writeRepositoryFile(state, 'README.md', 'Read me.\n');
  writeRepositoryFile(records, 'AGENTS.md', '---\npuni-doc-type: agents\n---\n\n# records\n');
  symlinkSync('AGENTS.md', join(records, 'CLAUDE.md'));
  writeProject(state, 'apps/one', 'one', { readWhen: 'changing one', readFirst: 'src/index.ts' });
  for (const seed of ['planA', 'planB'] as const) {
    const path = seedAt(seed, rules);
    writeRepositoryFile(
      records,
      path,
      rules < recordStatusEpoch ? legacy(path) : stampedRecord(path),
    );
  }
  for (const [path, text] of Object.entries(extra.state ?? {})) {
    writeRepositoryFile(state, path, text);
  }
  for (const [path, text] of Object.entries(extra.records ?? {})) {
    writeRepositoryFile(records, path, text);
  }
  for (const [root, remote] of [
    [state, join(parent, 'state.git')],
    [records, join(parent, 'records.git')],
  ] as const) {
    for (const [key, value] of [
      ['user.name', 't'],
      ['user.email', 't@t'],
      ['commit.gpgSign', 'false'],
      ['core.hooksPath', '.git/hooks'],
    ] as const) {
      runGit(root, ['config', key, value]);
    }
    plain(root, 'add', '-A');
    plain(root, 'commit', '-qm', 'first');
    plain(parent, 'init', '-q', '--bare', '-b', 'trunk', remote);
    const type = root === state ? 'system-state' : 'system-records';
    plain(root, 'remote', 'add', 'origin', fixtureRemotes[type]);
    plain(root, 'config', `url.${remote}.insteadOf`, fixtureRemotes[type]);
    plain(root, 'push', '-q', 'origin', 'trunk');
  }
  return parent;
}

/** What a fake agent answers each task with, the last answer repeated; a function is given the task's input. */
export type PuniFakeAgentAnswers = Readonly<Record<string, readonly unknown[]>>;

/** A fake agent that answers each task from `answers`, and the rounds it saw. */
function fakeAgent(answers: PuniFakeAgentAnswers) {
  const seen: PuniAdapterRoundRequest[] = [];
  const adapter: PuniAgentAdapter = {
    strategy: 'cli',
    agent: 'fake',
    continuation: 'chosenId',
    readSpec: (value) => ({ value: value as { strategy: string; agent: string } }),
    readModel: (value) => ({ value: value as { model: string } }),
    readPermissions: (tools) => ({ value: tools }),
    ambientNames: () => [],
    observeLogin: () =>
      Promise.resolve({ kind: 'observed', login: { billing: 'subscription', method: 'fake' } }),
    async performRound(round) {
      await round.rememberSession(`s-${String(seen.length)}` as PuniSessionHandle);
      const nth = seen.filter(({ task }) => task === round.task).length;
      seen.push(round);
      const given = answers[round.task] ?? [];
      const reply = given[Math.min(nth, given.length - 1)];
      return {
        kind: 'replied',
        reply:
          typeof reply === 'function' ? (reply as (input: unknown) => unknown)(round.input) : reply,
        receipt: {
          model: round.profile.model.model,
          login: { billing: 'subscription', method: 'fake' },
        },
      };
    },
  };
  return { adapter, seen };
}

const profile = (model: string) => ({
  agent: { strategy: 'cli', agent: 'fake' },
  model: { model },
});

/** The host's profiles: one that asks, and one that scores. */
const profiles = {
  profiles: { asking: profile('m-ask'), scoring: profile('m-score') },
  hints: { score: 'scoring' },
};

const lifetime = 'singleton:one-per-container-tree';

/** What a workflow command answered. */
export type PuniTestWorkflowAnswer = PuniWorkflowAnswer & {
  readonly outputs?: Readonly<Record<string, unknown>>;
};

/** What a run that is done published. */
export function publishedOf(answered: PuniTestWorkflowAnswer): {
  readonly path: string;
  readonly commit: string;
} {
  equal(answered.status, 'done', JSON.stringify(answered));
  return answered.outputs['published'] as { path: string; commit: string };
}

/**
 * A copy of `template` and the commands run in it as `puni` is, over the real services but the
 * records check, which finds what `findings` holds, and the sandboxes, unless `real` names them, and it runs the workflow `real` names. Every command gets a container of its own, as
 * every process does.
 */
export function openPair(
  scratch: PuniScratchDirectoryOwner,
  template: string,
  answers: PuniFakeAgentAnswers = {},
  real: {
    readonly check?: true;
    readonly sandboxes?: true;
    readonly workflow: 'plan' | 'build' | 'review';
    /** Scores with the profile that asks, so one model writes and scores. */
    readonly oneModel?: true;
  },
) {
  const parent = scratch.createDirectory('puni-pair-');
  cpSync(template, parent, { recursive: true, verbatimSymlinks: true });
  for (const name of ['demo', 'demo-records']) {
    const config = join(parent, name, '.git', 'config');
    writeFileSync(config, readFileSync(config, 'utf8').replace(template, parent));
  }
  const state = join(parent, 'demo');
  const records = join(parent, 'demo-records');
  const remote = join(parent, 'records.git');
  const findings: PuniRuleFinding[] = [];
  const agent = fakeAgent(answers);
  let beforeCheck: ((root: string) => void) | undefined;
  const dying: { at: 'record' | undefined } = { at: undefined };
  const stores = createRunStores();
  const runStores: PuniRunStores = {
    async open(location) {
      const store = await stores.open(location);
      const { records: kept } = store;
      return {
        ...store,
        close: () => store.close(),
        records: new Proxy(kept, {
          get(target, key) {
            const held: unknown = Reflect.get(target, key);
            if (typeof held !== 'function') return held;
            return (...args: unknown[]): unknown => {
              if (key === 'replace' && dying.at === 'record') throw new Error('killed');
              return Reflect.apply(held, target, args);
            };
          },
        }),
      };
    },
  };
  const worktree = join(parent, 'sandbox');
  const host = performingHost<PuniAgentAdapterEntry>({
    configuration: {
      profiles: real.oneModel === true ? { ...profiles, hints: { score: 'asking' } } : profiles,
    },
    agentAdapters: [{ strategy: 'cli', agent: 'fake', load: () => Promise.resolve(agent.adapter) }],
    runSandboxes: {
      open({ root, kind }) {
        if (!plain(root, 'worktree', 'list').includes(worktree)) {
          plain(root, 'worktree', 'add', '-q', '--detach', worktree);
        }
        return Promise.resolve({ kind, directory: worktree, environment: {} });
      },
      close: () => Promise.resolve(),
      headOf: (root) => Promise.resolve(plain(root, 'rev-parse', 'HEAD')),
      remoteTips: () => Promise.resolve({}),
      pushesSince: () => Promise.resolve([]),
      pullRequestsFor: () => Promise.resolve([]),
    },
  });
  const run = async (args: readonly string[], cwd = state) => {
    const base = createPuniContainer();
    const container = base.createIndependentContainer(
      [
        'recordsCheck',
        'runStores',
        'hostConfiguration',
        'agentAdapters',
        'runSandboxes',
        'roundSlots',
        'performanceLog',
      ],
      {
        recordsCheck: DiBag.providerWithLifetime({
          provider: () => ({
            judge: (cwd: string, root: string): readonly PuniRuleFinding[] => {
              beforeCheck?.(root);
              return real.check === true ? base.resolve('recordsCheck').judge(cwd, root) : findings;
            },
          }),
          lifetime,
        }),
        runStores: DiBag.providerWithLifetime({ provider: () => runStores, lifetime }),
        hostConfiguration: DiBag.providerWithLifetime({
          provider: () => host.hostConfiguration,
          lifetime,
        }),
        agentAdapters: DiBag.providerWithLifetime({ provider: () => host.agentAdapters, lifetime }),
        runSandboxes: DiBag.providerWithLifetime({
          provider: () => (real.sandboxes === true ? createRunSandboxes() : host.runSandboxes),
          lifetime,
        }),
        roundSlots: DiBag.providerWithLifetime({ provider: () => host.roundSlots, lifetime }),
        performanceLog: DiBag.providerWithLifetime({
          provider: () => host.performanceLog,
          lifetime,
        }),
      },
    );
    let stdout = '';
    let stderr = '';
    try {
      const io = {
        cwd,
        stdout: (text: string) => void (stdout += text),
        stderr: (text: string) => void (stderr += text),
      };
      const code = await runPuni(args, io, puniHostOf(container as unknown as PuniContainer));
      return { code, stdout, stderr };
    } finally {
      await container.close();
      await base.close();
    }
  };
  let file = join(parent, 'run.sqlite');
  let last: PuniTestWorkflowAnswer | undefined;
  const answer = async (args: readonly string[], cwd = state): Promise<PuniTestWorkflowAnswer> => {
    const ran = await run(args, cwd);
    equal(ran.stderr, '');
    last = JSON.parse(ran.stdout) as PuniTestWorkflowAnswer;
    return last;
  };
  /** The pause the last answer's ticket for `task` names, as every reply must. */
  const pauseFor = (task: string): string => {
    const tickets = last?.status === 'needs_agent' ? last.tasks : [];
    const pause = tickets.find((ticket) => ticket.task === task)?.pause;
    if (pause === undefined) throw new Error(`the last answer hands out no ${task} with a pause`);
    return pause;
  };
  return {
    parent,
    state,
    records,
    remote,
    /** The state file of the run. */
    stateFile: () => file,
    /** Keeps the next run in another state file. */
    useState: (name: string) => {
      file = join(parent, name);
    },
    findings,
    worktree,
    seen: agent.seen,
    run,
    /** What every later check does before it judges. */
    onCheck: (next: (root: string) => void) => {
      beforeCheck = next;
    },
    start: (inputs: Readonly<Record<string, string>>, ...more: readonly string[]) =>
      answer([
        ...['workflow', 'run', real.workflow, '--state', file],
        ...Object.entries(inputs).flatMap(([name, value]) => ['--input', `${name}=${value}`]),
        ...more,
      ]),
    next: (...more: readonly string[]) => answer(['workflow', 'next', '--state', file, ...more]),
    async submit(task: string, reply: unknown, cwd = state) {
      const replyFile = join(parent, 'reply.json');
      writeFileSync(replyFile, JSON.stringify(reply));
      const given = ['--state', file, '--task', task, '--pause', pauseFor(task)];
      return answer(['workflow', 'submit', ...given, '--result', replyFile], cwd);
    },
    /** Submits `reply` in a process that dies as the engine keeps its record. */
    async submitAndDie(task: string, reply: unknown) {
      const replyFile = join(parent, 'reply.json');
      writeFileSync(replyFile, JSON.stringify(reply));
      dying.at = 'record';
      const given = ['--state', file, '--task', task, '--pause', pauseFor(task)];
      const died = await run(['workflow', 'submit', ...given, '--result', replyFile]).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      dying.at = undefined;
      equal(died instanceof Error && died.message, 'killed');
    },
    /** Commits `changes` in another clone of the records repository and pushes them. */
    pushOther(changes: Readonly<Record<string, string>>) {
      const other = scratch.createDirectory('puni-other-');
      plain(other, 'clone', '-q', remote, 'clone');
      const clone = join(other, 'clone');
      for (const [path, text] of Object.entries(changes)) writeRepositoryFile(clone, path, text);
      plain(clone, 'add', '-A');
      plain(clone, 'commit', '-qm', 'other');
      plain(clone, 'push', '-q', 'origin', 'HEAD:trunk');
    },
    /** The text the records remote holds at `path`. */
    held: (path: string) => plain(remote, 'show', `refs/heads/trunk:${path}`),
    /** The data of the record the records remote holds at `path`. */
    recorded: (path: string): Record<string, unknown> => {
      const text = plain(remote, 'show', `refs/heads/trunk:${path}`);
      const [, json = ''] = /```json puni-data\n([\s\S]*?)\n```/u.exec(text) ?? [];
      return JSON.parse(json) as Record<string, unknown>;
    },
  };
}

/** What {@link openPair} gives. */
export type PuniTestGovernedPairHost = ReturnType<typeof openPair>;

/** The one ticket `answered` hands out. */
export function ticketOf(answered: PuniTestWorkflowAnswer) {
  equal(answered.status, 'needs_agent', JSON.stringify(answered));
  const [ticket, ...more] = answered.tasks;
  equal(more.length, 0);
  if (ticket === undefined) throw new Error('no ticket');
  return { ...ticket, input: ticket.input as Record<string, unknown> };
}
