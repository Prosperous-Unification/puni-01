import { afterEach, describe, expect, test } from 'bun:test';
import { ok, rejects } from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  checkoutModule,
  formatRegistry,
  ideaRulesVersion,
  type PuniRegisteredRepository,
} from '@puni-monorepo/shared-checkout';
import { acceptedForm2Digest, judgeForm2, judgeForm2Acceptance } from '@puni-monorepo/shared-plan';
import { digestOfDraft } from '@puni-monorepo/shared-drafting';
import {
  planningModule,
  type PuniPlanSettings,
  planSettings,
} from '@puni-monorepo/shared-planning';
import type { PuniWorkflowPoint } from '@puni-monorepo/shared-points';
import {
  judgePlanForm2,
  recordsModule,
  type PuniPlanForm2,
  type PuniRunFiling,
} from '@puni-monorepo/shared-records';
import {
  fixtureGitEnv,
  fixtureRemotes,
  runGit,
  writeRepositoryFile,
  closeAfterEach,
  createHostFileSystem,
  createHostRunStores,
  createCountingIds,
  createMemoryHost,
  createManualTimers,
  createAbsentCheckouts,
  createPerformingProviders,
  testEnv,
} from '@puni-monorepo/shared-testing';
import {
  type PuniGraphWorkflow,
  sha256,
  type PuniWorkflowAnswer,
  workflowModule,
} from '@puni-monorepo/shared-workflow';
import { DiBag } from 'di-bag';
import { createBuildHost, type PuniBuildHostRequirements } from './build-host';
import { planWorkflow, type PuniPlanSdk } from './plan';
import { refuseCall } from '@puni-monorepo/shared-service';
import type { PuniPlanDueIdea } from './plan-ideas';
import * as owner from './plan-owner';

const track = closeAfterEach();
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const at = '2031-01-01T00:00:00.000Z';
const meta = { finishedAt: at, puniVersion: '1.0.0' };
const look = { head: 'abcdef0', tree: 'b'.repeat(64), missing: [] };
const repository = (name: string) => ({
  root: `/srv/${name}`,
  remote: 'origin',
  url: `https://example.test/${name}.git`,
  branch: 'main',
});
const repositories = {
  state: { ...repository('state'), url: 'https://github.com/Prosperous-Unification/puni-01' },
  records: { ...repository('records'), destination: 'nav' },
};

/**
 * A fake host for `plan`: it pins settings of `values`, the defaults unless given (others as if
 * from a committed file), finds no stress
 * criteria and no problem in a draft, and files, checks and publishes whatever it is given; `filed`
 * keeps what it was asked to file.
 */
function fakeSdk(
  values: PuniPlanSettings = planSettings.defaults,
  dueIdeas: readonly PuniPlanDueIdea[] = [],
) {
  const filed: PuniRunFiling[] = [];
  const takenIdeas = [confirmedIdea, completedIdea].map((path) => ({
    path,
    ref: { path: path.replace(/\/0\d0-[a-z-]+\//u, '/'), digest: 'b'.repeat(64) },
  }));
  const found = {
    root: '/srv/state',
    type: 'system-state',
    registry: { rulesVersion: ideaRulesVersion },
  } as PuniRegisteredRepository;
  const puni: PuniPlanSdk = {
    navigator: {
      idea: { due: () => Promise.resolve({ output: dueIdeas }) },
      planning: {
        pin: {
          plan: () =>
            Promise.resolve({
              output: {
                commit: 'c'.repeat(40),
                repositories,
                settings: {
                  ...(values === planSettings.defaults
                    ? { source: 'default', commit: null }
                    : { source: 'nav/settings/plan/ours.json', commit: 'c'.repeat(40) }),
                  digest: 'd'.repeat(64),
                  overrides: {},
                  values,
                },
              },
              meta,
            }),
        },
        look: () => Promise.resolve({ output: look, meta }),
      },
      plan: { judge: () => Promise.resolve({ output: { problems: [] }, meta }) },
    },
    burokrat: {
      record: {
        current: ({ input }) =>
          Promise.resolve({ output: input.kind === 'idea' ? takenIdeas : [] }),
        file: ({ input }) => {
          filed.push(input);
          const path = `nav/plans/${input.date}-tea.md`;
          return Promise.resolve({
            output: {
              ...{ outcome: 'filed', conflicts: [], repository: input.repository, run: 'r' },
              ...{ base: 'e'.repeat(40), commit: 'f'.repeat(40), path, predecessors: [] },
              record: { path, digest: 'a'.repeat(64) },
              inputs: [],
            },
          });
        },
        check: () => Promise.resolve({ output: { blocks: [], others: [] } }),
        publish: ({ input }) =>
          Promise.resolve({
            output: {
              ...{ kind: 'published', commit: input.commit, branch: 'main' },
              ...{ checkout: 'kept', notes: [] },
            },
          }),
      },
    },
    checkoutRegistry: { locate: () => found, resolve: () => found },
    reviewTemplates: { load: () => ({ criteria: [] }) },
  };
  return { puni, filed };
}

const option = (id: string, text: string) => ({
  ...{ id, text, consequences: `${text} it is.` },
  ...{ effect: 'none', reversible: true },
});
const decision = (title: string, ids: readonly [string, string]) => ({
  ...{ kind: 'decision', title, criteria: ['leaves-nothing-undecided'], evidence: [] },
  options: ids.map((id) => option(id, `${title}: ${id}`)),
});

/**
 * Two points: which kettle, f-1, scored too unsure for the rules, waits for the owner; which cup,
 * f-2, is settled by them. Together they leave the plan confident enough that its owner is not asked
 * before the draft, and small, so nothing stress-tests it.
 */
const explored = {
  facts: ['The office has a kettle.'],
  points: [decision('Which kettle', ['k1', 'k2']), decision('Which cup', ['c1', 'c2'])],
};
const scored = {
  scores: [
    {
      ...{ point: 'f-1', impact: 50, rationale: 'Tea tastes of it.' },
      ...{
        weights: [
          { option: 'k1', weight: 60 },
          { option: 'k2', weight: 40 },
        ],
        other: 0,
      },
    },
    {
      ...{ point: 'f-2', impact: 60, rationale: 'Tea is drunk from it.' },
      ...{
        weights: [
          { option: 'c1', weight: 90 },
          { option: 'c2', weight: 10 },
        ],
        other: 0,
      },
    },
  ],
};
const drafted = {
  draft: {
    record: { title: 'Tea at the office', topics: 'tea', summary: 'Brew tea at the office.' },
    goal: 'Brew tea.',
    scope: { includes: ['Tea.'], leavesOut: ['Coffee.'] },
    design: {
      ...{ overview: 'A kettle and a cup.', requirements: [], components: [] },
      ...{ interfaces: [], risks: [], leftOut: [] },
    },
    steps: [{ code: 'build', title: 'Build' }],
    estimating: {
      method: 'pert',
      pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
      rounding: 'exact',
      depReach: 'whole-item',
    },
    workItems: [
      {
        ...{ number: '010', name: 'Brew', type: null, notes: '', evidence: ['Tea.'] },
        ...{ delivery: 'pr', dependsOn: [], priority: null, traces: [{ kind: 'goal' }] },
        estimates: [{ step: 'build', optimistic: 0.1, realistic: 0.2, pessimistic: 0.3 }],
        touches: ['src/tea.ts'],
        tests: { list: [{ name: 'src/tea.test.ts', proves: 'it brews' }] },
        docs: { list: [], none: 'no home changes' },
      },
    ],
    dispositions: [],
    finalReview: { id: 'code-quality', version: '1' },
    mayMerge: false,
  },
};

/** The task `answer` hands out, which must be `task`, and its input. */
function handedOut(answer: PuniWorkflowAnswer, task: string): Record<string, unknown> {
  expect(answer).toMatchObject({ status: 'needs_agent', tasks: [{ task }] });
  const out = answer.status === 'needs_agent' ? answer.tasks[0] : undefined;
  return (out?.input ?? {}) as Record<string, unknown>;
}

function planningHost(
  values?: PuniPlanSettings,
  dueIdeas: readonly PuniPlanDueIdea[] = [],
  committedPreset?: object,
  now: () => Date = () => new Date(at),
) {
  const root = mkdtempSync(join(tmpdir(), 'puni-plan-'));
  roots.push(root);
  const engine = track(
    DiBag.createBuilder()
      .withInstalledModules([workflowModule])
      .withServices({
        fileSystem: createHostFileSystem,
        clock: () => ({ now }),
        runStores: createHostRunStores,
        timers: () => createManualTimers().timers,
        ids: () => createCountingIds(),
        ...createPerformingProviders(),
        checkoutRegistry: createAbsentCheckouts,
      })
      .buildContainer(),
  ).resolve('graphWorkflowEngine');
  const env = testEnv(root, { actor: { kind: 'person', id: 'owner' } });
  const host = fakeSdk(values, dueIdeas);
  const { filed } = host;
  const puni = {
    ...host.puni,
    navigator: { ...host.puni.navigator, planning: { ...host.puni.navigator.planning } },
  };
  if (committedPreset !== undefined) {
    const records = repositories.records.root;
    const git = createMemoryHost(
      {},
      {
        repositories: {
          [records]: {
            committed: {
              'nav/settings/plan/default.json': JSON.stringify(committedPreset),
            },
          },
        },
      },
    ).services.git();
    const head = git.readFullHead(records);
    if (!('text' in head)) throw new Error('missing records commit');
    const resolver = track(
      DiBag.createBuilder()
        .withInstalledModules([planningModule])
        .withServices({ git: () => git })
        .buildContainer(),
    ).resolve('planningSettings');
    puni.navigator.planning.pin = {
      plan: ({ input }) =>
        Promise.resolve({
          meta,
          output: {
            repositories,
            commit: 'c'.repeat(40),
            settings: resolver.resolve({
              ...input,
              commit: head.text,
              root: records,
              definition: planSettings,
            }),
          },
        }),
    };
  }
  return { engine, env, puni, filed };
}

/** The engine and a workspace, and a run of `definition` over a fake host driven through `explore` to `score`. */
async function begun(
  definition: PuniGraphWorkflow<PuniPlanSdk>,
  values?: PuniPlanSettings,
  exploration: unknown = explored,
  dueIdeas: readonly PuniPlanDueIdea[] = [],
  inputs: Readonly<Record<string, string>> = {},
  committedPreset?: object,
  now: () => Date = () => new Date(at),
) {
  const { engine, env, puni, filed } = planningHost(values, dueIdeas, committedPreset, now);
  const state = 'run.sqlite';
  const reply = (task: string, given: unknown) =>
    engine.submit(definition, puni, env, { state, task, reply: given });
  const exploring = handedOut(
    await engine.start(definition, puni, {
      inputs: { goal: 'Brew tea.', ...inputs },
      env,
      state,
    }),
    'explore',
  );
  const explore = await reply('explore', exploration);
  if (explore.status === 'needs_agent' && explore.tasks[0]?.refusal !== undefined) {
    throw new Error(`explore was refused: ${explore.tasks[0].refusal}`);
  }
  handedOut(explore, 'score');
  return { engine, env, puni, state, reply, filed, exploring };
}

/**
 * The engine and a workspace, and a run of `definition` over a fake host driven through `explore`
 * and `score` to `draft`: `reply` replies to its open task, and `filed` is what the host was asked
 * to file.
 */
async function atDraft(
  definition: PuniGraphWorkflow<PuniPlanSdk>,
  values?: PuniPlanSettings,
  exploration: unknown = explored,
  dueIdeas: readonly PuniPlanDueIdea[] = [],
  inputs: Readonly<Record<string, string>> = {},
) {
  const run = await begun(definition, values, exploration, dueIdeas, inputs);
  handedOut(await run.reply('score', scored), 'draft');
  return run;
}

/** A run as `atDraft` gives it, driven on through `draft` to `review`. */
async function atReview(
  definition: PuniGraphWorkflow<PuniPlanSdk>,
  values?: PuniPlanSettings,
  exploration: unknown = explored,
  dueIdeas: readonly PuniPlanDueIdea[] = [],
  inputs: Readonly<Record<string, string>> = {},
) {
  const run = await atDraft(definition, values, exploration, dueIdeas, inputs);
  const review = handedOut(await run.reply('draft', drafted), 'review');
  return { ...run, review };
}

/** The one document the host was asked to file, under its title. */
function fileOf(filed: readonly PuniRunFiling[]) {
  expect(filed).toHaveLength(1);
  const [filing] = filed;
  const read = judgePlanForm2(filing?.document);
  expect(read).not.toHaveProperty('problem');
  return { title: filing?.title, document: 'document' in read ? read.document : undefined };
}

const notes = 'The office closes before the kettle arrives.';

const confirmedIdea = 'nav/ideas/020-confirmed/2030-11-01-tea-at-the-office.md';
const completedIdea = 'nav/ideas/040-completed/2030-10-01-coffee.md';

const kettleIdea: PuniPlanDueIdea = {
  path: 'nav/ideas/010-draft/2030-12-01-a-better-kettle.md',
  title: 'A better kettle',
  asked: 'Get a better kettle when the old one breaks.',
  due: '2030-12-31',
  conditions: [{ id: 'c1', text: 'The old kettle breaks.' }],
};

describe('[p20] plan and the ideas due', () => {
  test('a run hands the ideas due to explore, and ends with a line for those no point cites', async () => {
    const run = await atReview(planWorkflow, undefined, explored, [kettleIdea]);
    expect(run.exploring['dueIdeas']).toEqual([kettleIdea]);
    const digest = run.review['digest'];
    expect(await run.reply('review', { verdict: 'abandon', digest, notes })).toMatchObject({
      status: 'done',
      outputs: { ideasDue: '1 idea is due and not part of this plan: run puni navigator idea due' },
    });
  });

  test('an idea a point cites as evidence gets no closing line', async () => {
    const [kettle, cup] = explored.points;
    const citing = {
      ...explored,
      points: [{ ...kettle, evidence: [`${kettleIdea.path}: c1 holds`] }, cup],
    };
    const run = await atReview(planWorkflow, undefined, citing, [kettleIdea]);
    const digest = run.review['digest'];
    const done = await run.reply('review', { verdict: 'abandon', digest, notes });
    expect(done).toMatchObject({ status: 'done' });
    expect(done).not.toHaveProperty('outputs.ideasDue');
  });

  test('a plan that carries out an idea reads it in explore, and files it as completed', async () => {
    const run = await atReview(planWorkflow, undefined, explored, [], { idea: confirmedIdea });
    expect(run.exploring['idea']).toBe('nav/ideas/2030-11-01-tea-at-the-office.md');
    const digest = run.review['digest'];
    await run.reply('review', { verdict: 'abandon', digest, notes });
    expect(run.filed[0]?.completes).toEqual([
      { path: 'nav/ideas/2030-11-01-tea-at-the-office.md', digest: 'b'.repeat(64) },
    ]);
  });

  test('an idea not taken up, or carried out already, is refused before explore', async () => {
    for (const idea of [completedIdea, 'nav/ideas/010-draft/2030-12-01-a-better-kettle.md']) {
      await rejects(
        atDraft(planWorkflow, undefined, explored, [], { idea }),
        /is no idea taken up; move it to 020-confirmed/u,
      );
    }
  });

  test('explore is given no ideas where none is due', async () => {
    const run = await atDraft(planWorkflow);
    expect(run.exploring).not.toHaveProperty('dueIdeas');
  });
});

describe('[p20] plan', () => {
  test('abandoning a draft with an open point files the reason and the points, without the draft', async () => {
    const run = await atReview(planWorkflow);
    expect(run.review).toMatchObject({ needsYou: [{ id: 'f-1' }], resolved: [{ id: 'f-2' }] });
    const digest = run.review['digest'];
    expect(await run.reply('review', { verdict: 'abandon', digest, notes })).toMatchObject({
      status: 'done',
    });
    const { title, document } = fileOf(run.filed);
    expect(title).toBe('Tea at the office');
    expect(document).toMatchObject({
      schema: 'puni.plan/7',
      revision: 16,
      run: {
        workflow: 'plan',
        definitionDigest: expect.stringMatching(/^[0-9a-f]{64}$/u) as string,
      },
      outcome: 'abandoned',
      reason: notes,
      points: [
        { id: 'f-1', status: 'open', addedIn: 'S1' },
        {
          id: 'f-2',
          status: 'decided',
          addedIn: 'S1',
          resolution: { outcome: 'chosen', option: 'c1', by: 'rule', round: 'S2' },
        },
      ],
      reviews: [{ verdict: 'abandon', notes }],
    });
    expect(document?.points[0]).not.toHaveProperty('resolution');
    expect(document).not.toHaveProperty('plan');
  });

  test('offers its owner only the moves that can succeed', async () => {
    const run = await atReview(planWorkflow);
    expect(run.review['choices']).toEqual(['revise', 'abandon']);
    const digest = run.review['digest'];
    const refusalOf = async (reply: unknown) => {
      const answer = await run.reply('review', reply);
      expect(answer).toMatchObject({ status: 'needs_agent', tasks: [{ task: 'review' }] });
      return answer.status === 'needs_agent' ? answer.tasks[0]?.refusal : undefined;
    };
    expect(await refusalOf({ verdict: 'abandon', digest })).toMatch(/notes/u);
    expect(await refusalOf({ verdict: 'accept', digest, notes })).toMatch(/no decisions/u);
    expect(await refusalOf({ verdict: 'accept', digest })).toMatch(/f-1/u);
    const decided = {
      verdict: 'revise',
      digest,
      decisions: [{ point: 'f-1', outcome: 'chosen', option: 'k1', reason: 'It is quiet.' }],
    };
    expect(handedOut(await run.reply('review', decided), 'review')['choices']).toEqual([
      'accept',
      'revise',
      'abandon',
    ]);
  });

  test('accepting a draft once its open point is decided files the draft', async () => {
    const run = await atReview(planWorkflow);
    const decided = {
      verdict: 'revise',
      digest: run.review['digest'],
      decisions: [{ point: 'f-1', outcome: 'chosen', option: 'k1', reason: 'It is quiet.' }],
    };
    const again = handedOut(await run.reply('review', decided), 'review');
    const accepted = { verdict: 'accept', digest: again['digest'] };
    expect(await run.reply('review', accepted)).toMatchObject({ status: 'done' });
    const { title, document } = fileOf(run.filed);
    expect(title).toBe('Tea at the office');
    expect(document).toMatchObject({
      revision: 16,
      outcome: 'accepted',
      acceptance: { kind: 'owner', digest: again['digest'] },
      points: [
        { id: 'f-1', status: 'decided', resolution: { by: 'owner', round: 'S4' } },
        { id: 'f-2', status: 'decided', resolution: { by: 'rule', round: 'S2' } },
      ],
      rounds: [
        { id: 'S1', node: 'explore' },
        { id: 'S2', node: 'score' },
        {},
        { id: 'S4', node: 'review' },
        {},
      ],
      plan: { record: drafted.draft.record, workItems: [{ number: '010' }] },
    });
    if (document?.outcome !== 'accepted') throw new Error('the filed plan is not accepted');
    expect(judgeForm2(document, Infinity)).toEqual([]);
  });

  test('refuses a draft with no work items once its tasks are due, naming them', async () => {
    const run = await atDraft(planWorkflow);
    const empty = { ...drafted, draft: { ...drafted.draft, workItems: [] } };
    const refused = await run.reply('draft', empty);
    expect(refused).toMatchObject({ status: 'needs_agent', tasks: [{ task: 'draft' }] });
    const refusal = refused.status === 'needs_agent' ? refused.tasks[0]?.refusal : undefined;
    expect(refusal).toMatch(/workItems/u);
  });
});

describe("[p20] a plan whose settings delegate the owner's decisions", () => {
  const delegating = { ...planSettings.defaults, autonomy: { mode: 'delegate' as const } };

  test('reaches review with nobody asked, shows what it decided, and files once the owner accepts', async () => {
    const run = await atReview(planWorkflow, delegating);
    expect(run.review['decidedForYou']).toEqual(['f-1']);
    expect(run.review['needsYou']).toEqual([]);
    const accepted = { verdict: 'accept', digest: run.review['digest'] };
    expect(await run.reply('review', accepted)).toMatchObject({ status: 'done' });
    const { document } = fileOf(run.filed);
    expect(document).toMatchObject({
      schema: 'puni.plan/7',
      acceptance: { kind: 'owner' },
      points: [
        {
          id: 'f-1',
          status: 'decided',
          resolution: { outcome: 'chosen', option: 'k1', by: 'delegate' },
        },
        {},
      ],
    });
    expect(document?.points[0]?.resolution).not.toHaveProperty('round');
  });
});

describe('[p20] a plan whose points rest on one another', () => {
  test('reopens a point when the decision it assumes is taken anew at review', async () => {
    const [kettle, cup] = explored.points;
    const related = {
      ...explored,
      points: [
        {
          ...kettle,
          relations: [{ kind: 'assumes', to: 'f-2', option: 'c1', why: 'Sized for it.' }],
        },
        cup,
      ],
    };
    const run = await atReview(planWorkflow, undefined, related);
    const decide = (digest: unknown, point: string, option: string) => ({
      verdict: 'revise',
      digest,
      decisions: [{ point, outcome: 'chosen', option, reason: 'So.' }],
    });
    const kettleDecided = handedOut(
      await run.reply('review', decide(run.review['digest'], 'f-1', 'k1')),
      'review',
    );
    expect(kettleDecided['needsYou']).toEqual([]);
    const cupChanged = handedOut(
      await run.reply('review', decide(kettleDecided['digest'], 'f-2', 'c2')),
      'review',
    );
    expect(cupChanged['needsYou']).toMatchObject([
      { id: 'f-1', reopened: 'f-2 was decided anew, which it assumes' },
    ]);
  });

  test('lets the owner relate points at review, and follows the relation from then on', async () => {
    const run = await atReview(planWorkflow);
    const assumes = {
      point: 'f-1',
      kind: 'assumes',
      to: 'f-2',
      option: 'c1',
      why: 'Sized for it.',
    };
    const revise = (digest: unknown, more: object) => ({ verdict: 'revise', digest, ...more });
    const refused = await run.reply(
      'review',
      revise(run.review['digest'], { relate: [{ ...assumes, to: 'f-9' }] }),
    );
    expect(refused).toMatchObject({ status: 'needs_agent', tasks: [{ task: 'review' }] });
    const refusal = refused.status === 'needs_agent' ? refused.tasks[0]?.refusal : undefined;
    expect(refusal).toMatch(/f-9/u);
    const decisions = [{ point: 'f-1', outcome: 'chosen', option: 'k1', reason: 'So.' }];
    const related = handedOut(
      await run.reply('review', revise(run.review['digest'], { relate: [assumes], decisions })),
      'review',
    );
    expect(related['needsYou']).toEqual([]);
    const cup = [{ point: 'f-2', outcome: 'chosen', option: 'c2', reason: 'So.' }];
    const changed = handedOut(
      await run.reply('review', revise(related['digest'], { decisions: cup })),
      'review',
    );
    expect(changed['needsYou']).toMatchObject([{ id: 'f-1' }]);
  });

  test('refuses an explore reply whose relation names no point', async () => {
    const [kettle, cup] = explored.points;
    const dangling = {
      ...explored,
      points: [{ ...kettle, relations: [{ kind: 'informs', to: 'f-9', why: 'Seen.' }] }, cup],
    };
    await rejects(atReview(planWorkflow, undefined, dangling), /explore was refused: .*f-9/u);
  });
});

/** What follow says each round: what PUNI understands and assumes, and what the work shows, if anything. */
const understood = (
  understanding = 'Tea is brewed at the office.',
  shows: readonly { readonly kind: 'screen' | 'command'; readonly name: string }[] = [],
) => ({ understanding, assumed: ['The office has power.'], shows, points: [] });

describe('[p20] a plan made together with the person', () => {
  test('a run made together follows each round of answers with the questions they open, then drafts and files with nobody asked again', async () => {
    const values: PuniPlanSettings = {
      ...planSettings.defaults,
      acceptance: 'waived',
      autonomy: { mode: 'delegate', accept: { ownerAt: 70, agentFrom: 60 } },
      together: true,
      ask: { rounds: { small: 3 } },
    };
    const run = await begun(planWorkflow, values);
    expect(handedOut(await run.reply('score', scored), 'follow')).toMatchObject({ round: 0 });
    const first = handedOut(await run.reply('follow', understood()), 'ask');
    expect(first['needsYou']).toMatchObject([{ id: 'f-1' }]);
    const kettle = {
      point: 'f-1',
      outcome: 'chosen',
      option: 'k1',
      reason: 'Quiet.',
      said: 'words',
    };
    const following = handedOut(await run.reply('ask', { decisions: [kettle] }), 'follow');
    expect(following).toMatchObject({ round: 1, answers: [{ id: 'f-1' }], firstId: 'f-3' });
    const spoons = ['s1', 's2', 's3', 's4', 's5'].map((id) => decision(`Spoon ${id}`, ['a', 'b']));
    handedOut(await run.reply('follow', { ...understood(), points: spoons }), 'score');
    const weights = [
      { option: 'a', weight: 60 },
      { option: 'b', weight: 40 },
    ];
    const scores = [40, 45, 50, 55, 58].map((impact, index) => ({
      ...{ point: `f-${String(index + 3)}`, impact, rationale: 'Tea is stirred.' },
      ...{ weights, other: 0 },
    }));
    const weightiest = handedOut(await run.reply('score', { scores }), 'ask');
    const idsOf = (input: Record<string, unknown>) =>
      (input['needsYou'] as readonly { readonly id: string }[]).map(({ id }) => id);
    expect(idsOf(weightiest)).toEqual(['f-7', 'f-6', 'f-5', 'f-4']);
    handedOut(await run.reply('ask', { decisions: [] }), 'follow');
    const last = handedOut(await run.reply('follow', understood()), 'ask');
    expect(idsOf(last)).toEqual(['f-3']);
    handedOut(await run.reply('ask', { decisions: [] }), 'follow');
    const merges = { by: 'person', words: 'I merge the pieces myself.' };
    const feel = handedOut(await run.reply('follow', { ...understood(), merges }), 'feel');
    expect(feel).toMatchObject({ choices: { merges: 'person' } });
    const yes = { verdict: 'good', said: 'words', digest: feel['digest'] };
    handedOut(await run.reply('feel', yes), 'draft');
    expect(await run.reply('draft', drafted)).toMatchObject({ status: 'done' });
    const { document } = fileOf(run.filed);
    expect(document).toMatchObject({
      outcome: 'accepted',
      acceptance: { kind: 'waived' },
      points: [
        { id: 'f-1', resolution: { by: 'owner' } },
        { id: 'f-2', resolution: { by: 'rule' } },
        ...[3, 4, 5, 6, 7].map((id) => ({
          id: `f-${String(id)}`,
          resolution: { outcome: 'chosen', option: 'a', by: 'delegate' },
        })),
      ],
    });
    expect(document?.rounds.map(({ node }) => node)).toEqual([
      ...['explore', 'score', 'follow', 'ask', 'follow', 'score', 'ask', 'follow', 'ask'],
      ...['follow', 'feel', 'draft'],
    ]);
  });
});

describe('[p20] the mockup rounds and the one yes of a plan made together', () => {
  const togetherUnasked: PuniPlanSettings = {
    ...planSettings.defaults,
    acceptance: 'waived',
    autonomy: { mode: 'delegate', accept: { ownerAt: 70, agentFrom: 60 } },
    together: true,
  };
  /** Scores sure of each point, so the person is asked nothing before the yes. */
  const sure = {
    scores: scored.scores.map((score) => ({
      ...score,
      weights: score.weights.map(({ option }, index) => ({ option, weight: [90, 10][index] })),
    })),
  };
  const refusalOf = (answer: PuniWorkflowAnswer) =>
    answer.status === 'needs_agent' ? answer.tasks[0]?.refusal : undefined;
  const brewing = (...printed: readonly string[]) => ({
    files: [{ name: 'sessions/brew.txt', text: ['$ tea brew', ...printed].join('\n') }],
  });
  const screens = (...shown: readonly string[]) => ({
    files: [
      { name: 'canvas.json', text: '{ "artboards": ["Brew"] }' },
      {
        name: 'Brew.dc.html',
        text: [
          '<script src="ds/components/lib/react19.js"></script>',
          '<script src="support.js"></script>',
          ...shown,
        ].join('\n'),
      },
    ],
    canvas: { artifact: 'tea-screens', version: String(shown.length), kit: 'puni-01@abcdef0' },
  });
  const cup = (said: 'words' | 'reading') => ({
    ...{ point: 'f-2', outcome: 'chosen', option: 'c2', reason: 'The big cup.', said },
  });

  test('the mockup comes back until the yes, and a yes to an earlier round is refused', async () => {
    const run = await begun(planWorkflow, togetherUnasked);
    handedOut(await run.reply('score', sure), 'follow');
    const shows = [{ kind: 'command', name: 'tea brew' }] as const;
    const making = handedOut(await run.reply('follow', understood(undefined, shows)), 'mockup');
    expect(making).toMatchObject({ round: 1, shows });
    const address = ['10', '1', '2', '3'].join('.');
    const leaking = await run.reply('mockup', brewing(`error: no kettle at ${address}`));
    expect(refusalOf(leaking)).toMatch(/sessions\/brew\.txt line 2 holds an IPv4 address/u);
    expect(refusalOf(leaking)).not.toContain(address);
    const first = handedOut(await run.reply('mockup', brewing('error: no cup')), 'feel');
    expect(first).toMatchObject({ mockup: { round: 1 } });
    const change = { verdict: 'change', feedback: 'Say which cup is missing.' };
    const again = handedOut(await run.reply('feel', change), 'mockup');
    expect(again).toMatchObject({ round: 2, feedback: change.feedback, last: { round: 1 } });
    const unsaid = await run.reply('mockup', brewing('error: no big cup'));
    expect(refusalOf(unsaid)).toMatch(/changed/u);
    const named = { ...brewing('error: no big cup'), changed: 'The error names the cup.' };
    const second = handedOut(await run.reply('mockup', named), 'feel');
    expect(second).toMatchObject({ mockup: { round: 2, changed: named.changed } });
    expect(second['digest']).not.toBe(first['digest']);
    const late = { verdict: 'good', said: 'words', digest: first['digest'] };
    expect(refusalOf(await run.reply('feel', late))).toMatch(/digest/u);
    handedOut(await run.reply('feel', { ...late, digest: second['digest'] }), 'draft');
  });

  test('work with nothing to show waits for a yes to the written summary, also when no question was asked, and a change goes through follow to a new one', async () => {
    const run = await begun(planWorkflow, togetherUnasked);
    handedOut(await run.reply('score', sure), 'follow');
    const feel = handedOut(await run.reply('follow', understood()), 'feel');
    expect(feel).not.toHaveProperty('mockup');
    expect(feel['summary']).toBe(
      [
        'Understood: Tea is brewed at the office.',
        '',
        'Assumed:',
        '- The office has power.',
        '',
        'Read out of your words:',
        '- nothing',
        '',
        'Nothing will be shown: this summary is what you say yes to.',
      ].join('\n'),
    );
    const change = { verdict: 'change', feedback: 'It is green tea.' };
    const following = handedOut(await run.reply('feel', change), 'follow');
    expect(following).toMatchObject({ change: change.feedback });
    const green = understood('Green tea is brewed at the office.');
    const renewed = handedOut(await run.reply('follow', green), 'feel');
    expect(renewed['summary']).toMatch(/^Understood: Green tea/u);
    expect(renewed['digest']).not.toBe(feel['digest']);
    const old = { verdict: 'good', said: 'words', digest: feel['digest'] };
    expect(refusalOf(await run.reply('feel', old))).toMatch(/digest/u);
    handedOut(await run.reply('feel', { ...old, digest: renewed['digest'] }), 'draft');
    expect(await run.reply('draft', drafted)).toMatchObject({ status: 'done' });
    const { document } = fileOf(run.filed);
    expect(document?.rounds.map(({ node }) => node)).toEqual([
      ...['explore', 'score', 'follow', 'feel', 'follow', 'feel', 'draft'],
    ]);
  });

  test('a choice decided with a yes to the summary leaves its text and digest as they were, and one that corrects a reading needs a new summary', async () => {
    const run = await begun(planWorkflow, togetherUnasked);
    handedOut(await run.reply('score', scored), 'follow');
    handedOut(await run.reply('follow', understood()), 'ask');
    const read = {
      ...{ point: 'f-1', outcome: 'chosen', option: 'k2', reason: 'They want it quiet.' },
      said: 'reading',
    };
    handedOut(await run.reply('ask', { decisions: [read] }), 'follow');
    const feel = handedOut(await run.reply('follow', understood()), 'feel');
    expect(feel['summary']).toContain('- f-1 Which kettle: Which kettle: k2. They want it quiet.');
    expect(feel).toMatchObject({ readings: [{ id: 'f-1' }] });
    const words = { ...read, option: 'k1', reason: 'I said k1.', said: 'words' };
    const yes = { verdict: 'good', said: 'words', digest: feel['digest'] };
    const correcting = await run.reply('feel', { ...yes, decisions: [words] });
    expect(refusalOf(correcting)).toMatch(/send it as a change, which makes a new summary/u);
    const readCup = await run.reply('feel', { ...yes, decisions: [cup('reading')] });
    expect(refusalOf(readCup)).toMatch(/send it as a change/u);
    const change = { verdict: 'change', feedback: 'The kettle is k1.', decisions: [words] };
    handedOut(await run.reply('feel', change), 'follow');
    const renewed = handedOut(await run.reply('follow', understood()), 'feel');
    expect(renewed['summary']).toContain('Read out of your words:\n- nothing');
    expect(renewed['digest']).not.toBe(feel['digest']);
    const chosen = { ...yes, digest: renewed['digest'], decisions: [cup('words')] };
    handedOut(await run.reply('feel', chosen), 'draft');
    expect(await run.reply('draft', drafted)).toMatchObject({ status: 'done' });
    const { document } = fileOf(run.filed);
    expect(document?.points).toMatchObject([
      { id: 'f-1', resolution: { option: 'k1', by: 'owner' } },
      { id: 'f-2', resolution: { option: 'c2', by: 'owner' } },
    ]);
  });

  test("a yes an agent read out of the person's words is refused, also in settings that delegate", async () => {
    const run = await begun(planWorkflow, togetherUnasked);
    handedOut(await run.reply('score', sure), 'follow');
    const feel = handedOut(await run.reply('follow', understood()), 'feel');
    const yes = { verdict: 'good', digest: feel['digest'] };
    expect(refusalOf(await run.reply('feel', { ...yes, said: 'reading' }))).toMatch(
      /ask the person/u,
    );
    expect(refusalOf(await run.reply('feel', yes))).toMatch(/said words/u);
    handedOut(await run.reply('feel', { ...yes, said: 'words' }), 'draft');
  });

  test('a choice and who merges, decided with the yes or with a change while a mockup is shown, are kept, and the mockup step does not get them', async () => {
    const run = await begun(planWorkflow, togetherUnasked);
    handedOut(await run.reply('score', sure), 'follow');
    const shows = [{ kind: 'screen', name: 'Brew' }] as const;
    handedOut(await run.reply('follow', understood(undefined, shows)), 'mockup');
    const first = handedOut(await run.reply('mockup', screens('<p>Brew</p>')), 'feel');
    expect(first).toMatchObject({ choices: { merges: 'person' } });
    const merges = { by: 'person', words: 'I merge the pieces myself.' };
    const change = {
      ...{ verdict: 'change', feedback: 'Show the cup.', said: 'words' },
      ...{ decisions: [cup('words')], merges },
    };
    const making = handedOut(await run.reply('feel', change), 'mockup');
    for (const held of ['The big cup', 'I merge', 'Which cup', 'merges', 'decisions']) {
      expect(JSON.stringify(making)).not.toContain(held);
    }
    const changed = { ...screens('<p>Brew</p>', '<p>Cup</p>'), changed: 'A cup is shown.' };
    const second = handedOut(await run.reply('mockup', changed), 'feel');
    const choices = second['choices'] as {
      readonly merges: string;
      readonly points: readonly { readonly id: string }[];
    };
    expect(choices.merges).toBe('person');
    expect(choices.points.find(({ id }) => id === 'f-2')).toMatchObject({
      resolution: { option: 'c2', by: 'owner' },
    });
    const kettle = {
      point: 'f-1',
      outcome: 'chosen',
      option: 'k2',
      reason: 'Quiet.',
      said: 'words',
    };
    const yes = { verdict: 'good', said: 'words', digest: second['digest'], decisions: [kettle] };
    handedOut(await run.reply('feel', yes), 'draft');
    expect(await run.reply('draft', drafted)).toMatchObject({ status: 'done' });
    const { document } = fileOf(run.filed);
    expect(document?.points).toMatchObject([
      { id: 'f-1', resolution: { option: 'k2', by: 'owner' } },
      { id: 'f-2', resolution: { option: 'c2', by: 'owner' } },
    ]);
    expect(document?.rounds.map(({ node }) => node)).toEqual([
      ...['explore', 'score', 'follow', 'mockup', 'feel', 'mockup', 'feel', 'draft'],
    ]);
  });
  test('a round that shows only a pretend session where follow named screens is refused, and feel never sees it', async () => {
    const run = await begun(planWorkflow, togetherUnasked);
    handedOut(await run.reply('score', sure), 'follow');
    const shows = [
      { kind: 'screen', name: 'Brew' },
      { kind: 'command', name: 'tea brew' },
    ] as const;
    handedOut(await run.reply('follow', understood(undefined, shows)), 'mockup');
    const sessionOnly = await run.reply('mockup', brewing('error: no cup'));
    expect(refusalOf(sessionOnly)).toMatch(/follow named screens to show, .* no artboard/u);
    handedOut(sessionOnly, 'mockup');
    const screensOnly = await run.reply('mockup', screens('<p>Brew</p>'));
    expect(refusalOf(screensOnly)).toMatch(/follow named commands to show, .* no pretend session/u);
    const both = screens('<p>Brew</p>');
    const shown = { ...both, files: [...both.files, ...brewing('error: no cup').files] };
    const feel = handedOut(await run.reply('mockup', shown), 'feel');
    expect(feel).toMatchObject({ mockup: { round: 1 } });
  });

  test('after feedback the same files with a new changed text are refused as no change, and the old digest starts no draft', async () => {
    const run = await begun(planWorkflow, togetherUnasked);
    handedOut(await run.reply('score', sure), 'follow');
    const shows = [{ kind: 'command', name: 'tea brew' }] as const;
    handedOut(await run.reply('follow', understood(undefined, shows)), 'mockup');
    const first = handedOut(await run.reply('mockup', brewing('error: no cup')), 'feel');
    const change = { verdict: 'change', feedback: 'Say which cup is missing.' };
    handedOut(await run.reply('feel', change), 'mockup');
    const same = { ...brewing('error: no cup'), changed: 'The error names the cup.' };
    const unchanged = await run.reply('mockup', same);
    expect(refusalOf(unchanged)).toMatch(/those of the last round, whatever changed says/u);
    handedOut(unchanged, 'mockup');
    const named = { ...brewing('error: no big cup'), changed: 'The error names the cup.' };
    const second = handedOut(await run.reply('mockup', named), 'feel');
    const late = { verdict: 'good', said: 'words', digest: first['digest'] };
    expect(refusalOf(await run.reply('feel', late))).toMatch(/digest/u);
    handedOut(await run.reply('feel', { ...late, digest: second['digest'] }), 'draft');
  });

  test('takeFollowed is exported, and a decision it takes replaces what PUNI had chosen', () => {
    const { takeFollowed } = owner;
    const options = ['k1', 'k2'].map((id) => ({
      ...{ id, text: id, consequences: `${id} it is.` },
      ...({ effect: 'none', reversible: true } as const),
    }));
    const chosen = { outcome: 'chosen', option: 'k1', effect: 'none', reason: 'Cheaper.' } as const;
    const kettle: PuniWorkflowPoint = {
      ...{ id: 'f-1', kind: 'decision', title: 'Which kettle', criteria: [], evidence: [] },
      ...{ options, impact: 50, resolution: { ...chosen, by: 'delegate' } },
    };
    const decision = { point: 'f-1', outcome: 'chosen', option: 'k2', reason: 'Quiet.' } as const;
    const decided = takeFollowed({ points: [kettle], flagged: undefined }, [
      { ...decision, said: 'words' },
    ]);
    expect(decided).toMatchObject({
      update: { points: [{ id: 'f-1', resolution: { option: 'k2', by: 'owner' } }] },
    });
  });
});

describe('[p20] the review limits of a plan', () => {
  const limited = (review: NonNullable<PuniPlanSettings['review']>): PuniPlanSettings => ({
    ...planSettings.defaults,
    review,
  });
  const refusalOf = (answer: PuniWorkflowAnswer) =>
    answer.status === 'needs_agent' ? answer.tasks[0]?.refusal : undefined;

  test('at the last review offers accept, not revise, and files what is open as deferred to the owner', async () => {
    const run = await atReview(planWorkflow, limited({ maxReviews: 1 }));
    expect(run.review).toMatchObject({
      choices: ['accept', 'abandon'],
      limits: { review: 1, maxReviews: 1, lastReview: true },
      needsYou: [],
    });
    const digest = run.review['digest'];
    const revise = { verdict: 'revise', digest, notes };
    expect(refusalOf(await run.reply('review', revise))).toMatch(/review\.maxReviews/u);
    expect(await run.reply('review', { verdict: 'accept', digest })).toMatchObject({
      status: 'done',
    });
    const { document } = fileOf(run.filed);
    expect(document).toMatchObject({
      outcome: 'accepted',
      points: [
        {
          id: 'f-1',
          status: 'decided',
          resolution: {
            outcome: 'deferred',
            by: 'rule',
            round: 'S4',
            reason: expect.stringMatching(/hard limit of 1 reviews was reached/u) as string,
          },
        },
        { id: 'f-2', resolution: { outcome: 'chosen' } },
      ],
      reviews: [{ verdict: 'accept' }],
    });
    if (document?.outcome !== 'accepted') throw new Error('the filed plan is not accepted');
    expect(judgeForm2(document, Infinity)).toEqual([]);
  });

  test('reaches its last review as the settings say, and never another', async () => {
    const run = await atReview(planWorkflow, limited({ maxReviews: 2 }));
    expect(run.review).toMatchObject({ choices: ['revise', 'abandon'], limits: { review: 1 } });
    const decided = [{ point: 'f-1', outcome: 'chosen', option: 'k1', reason: 'Quiet.' }];
    const revise = { verdict: 'revise', digest: run.review['digest'], decisions: decided };
    const last = handedOut(await run.reply('review', revise), 'review');
    expect(last).toMatchObject({
      choices: ['accept', 'abandon'],
      limits: { review: 2, lastReview: true },
    });
    const again = { verdict: 'revise', digest: last['digest'], notes };
    const refused = await run.reply('review', again);
    expect(refused).toMatchObject({ status: 'needs_agent', tasks: [{ task: 'review' }] });
    expect(refusalOf(refused)).toMatch(/review 2, the last/u);
    const atDefault = await atReview(planWorkflow);
    expect(atDefault.review).toMatchObject({ limits: { maxReviews: 8, lastReview: false } });
  });

  /** A point the drafter found after the first review, scored at `impact`, confidently. */
  async function spoonAfterReview(values: PuniPlanSettings, impact: number) {
    const run = await atReview(planWorkflow, values);
    const decisions = [{ point: 'f-1', outcome: 'chosen', option: 'k1', reason: 'Quiet.' }];
    const revise = { verdict: 'revise', digest: run.review['digest'], decisions, notes };
    handedOut(await run.reply('review', revise), 'draft');
    const choices = [decision('Which spoon', ['s1', 's2'])];
    handedOut(await run.reply('draft', { ...drafted, choices }), 'score');
    const weights = [
      { option: 's1', weight: 90 },
      { option: 's2', weight: 10 },
    ];
    const spoon = { point: 'f-3', impact, rationale: 'Tea is stirred.', weights, other: 0 };
    const answer = await run.reply('score', { scores: [spoon] });
    expect(answer.status).toBe('needs_agent');
    const next = answer.status === 'needs_agent' ? answer.tasks[0] : undefined;
    return { run, next: next?.task, input: (next?.input ?? {}) as Record<string, unknown> };
  }

  test('drops a low-impact point found after the limit, which then blocks nothing', async () => {
    const values = limited({ lowImpactPointsAfter: 1 });
    const { run, next, input } = await spoonAfterReview(values, 70);
    expect(next).toBe('review');
    expect(input).toMatchObject({
      choices: ['accept', 'revise', 'abandon'],
      limits: { droppedLowImpact: 1, lowImpactPointsAfter: 1, lowImpactBelow: 80 },
      needsYou: [],
    });
    expect(JSON.stringify(input)).not.toContain('Which spoon');
    expect(await run.reply('review', { verdict: 'accept', digest: input['digest'] })).toMatchObject(
      { status: 'done' },
    );
    const { document } = fileOf(run.filed);
    expect(document?.points.map(({ id }) => id)).toEqual(['f-1', 'f-2']);
    expect(JSON.stringify(document)).not.toContain('Which spoon');
  });

  test.each([
    ['a high-impact point after the limit', limited({ lowImpactPointsAfter: 1 }), 80],
    [
      'a point under a lower threshold',
      limited({ lowImpactPointsAfter: 1, lowImpactBelow: 70 }),
      70,
    ],
    ['a low-impact point before the default limit', planSettings.defaults, 70],
  ] as const)('keeps %s open for the owner', async (_, values, impact) => {
    const { run, next } = await spoonAfterReview(values, impact);
    expect(next).toBe('stress');
    const input = handedOut(await run.reply('stress', { run: 1, candidates: [] }), 'review');
    expect(input['needsYou']).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'f-3' })]),
    );
    expect(input['choices']).not.toContain('accept');
  });
});

describe('[p30] a run of the plan at revision 4', () => {
  test('is refused by this plan, which names why, and finishes with the definition that started it', async () => {
    const earlier: PuniGraphWorkflow<PuniPlanSdk> = { ...planWorkflow, revision: 4 };
    const run = await atReview(earlier);
    await rejects(
      run.engine.next(planWorkflow, run.puni, run.env, run.state),
      /the workflow plan changed since the run kept in .*run\.sqlite started; finish it with the earlier definition or start a new run/u,
    );
    const abandoned = { verdict: 'abandon', digest: run.review['digest'], notes };
    expect(await run.reply('review', abandoned)).toMatchObject({ status: 'done' });
    const { title, document } = fileOf(run.filed);
    expect(title).toBe('Tea at the office');
    expect(document).toMatchObject({ outcome: 'abandoned', reason: notes });
  });
});

describe('[p10] pinned plan workflow', () => {
  test('default delegation and strict approval checkpoints', async () => {
    const preset = {
      schemaVersion: 2,
      owner: {
        finalAcceptance: 'conditional-waiver',
        decidePointsWhenAbsent: true,
        reviewDelegatedDecisionWhen: { impactAtLeastPercent: 70, confidenceBelowPercent: 70 },
      },
      ownerReview: { maxRoundsBeforeDeciding: 1 },
    };
    const point = {
      ...decision('Which kettle', ['k1', 'k2']),
      evidence: ['The office has a kettle.'],
    };
    const exploration = { ...explored, points: [point] };
    const scores = {
      scores: [
        {
          ...scored.scores[0],
          impact: 40,
          weights: [
            { option: 'k1', weight: 70 },
            { option: 'k2', weight: 30 },
          ],
        },
      ],
    };
    const routine = await begun(planWorkflow, undefined, exploration, [], {}, preset);
    handedOut(await routine.reply('score', scores), 'draft');
    const proposed = { draft: { ...drafted.draft, mayMerge: true } };
    expect(await routine.reply('draft', proposed)).toMatchObject({ status: 'done' });
    const filed = fileOf(routine.filed).document;
    expect(filed).toMatchObject({
      outcome: 'accepted',
      plan: { mayMerge: false },
      acceptance: { kind: 'waived' },
      points: [{ resolution: { by: 'delegate', option: 'k1' } }],
    });
    if (filed === undefined) throw new Error('missing accepted plan');
    expect(judgeForm2Acceptance(filed)).toBeUndefined();

    const strict = await begun(
      planWorkflow,
      undefined,
      exploration,
      [],
      { strictness: 'strict' },
      preset,
    );
    const ask = handedOut(await strict.reply('score', scores), 'ask');
    expect(ask).toMatchObject({
      needsYou: [{ id: 'f-1' }],
      mergeAuthority: { requiredBy: 'implementation' },
    });
    const merges = { by: 'puni', words: 'Merge this plan after its checks pass.' };
    handedOut(
      await strict.reply('ask', {
        decisions: [
          { point: 'f-1', outcome: 'chosen', option: 'k1', said: 'words', reason: 'It is quiet.' },
        ],
        merges,
      }),
      'draft',
    );
    const concrete = handedOut(await strict.reply('draft', drafted), 'ask');
    expect(concrete['mergeAuthority']).toMatchObject({
      work: [{ delivery: 'pr', touches: ['src/tea.ts'] }],
    });
    handedOut(await strict.reply('ask', { merges, decisions: [] }), 'stress');
    const review = handedOut(await strict.reply('stress', { run: 1, candidates: [] }), 'review');
    expect(review).toMatchObject({
      limits: { lastReview: true },
      draft: { mayMerge: true },
      choices: ['accept', 'abandon'],
    });
    expect(
      await strict.reply('review', { verdict: 'accept', digest: review['digest'] }),
    ).toMatchObject({ status: 'done' });
    const accepted = fileOf(strict.filed).document;
    if (accepted === undefined) throw new Error('missing owner acceptance');
    expect(judgeForm2Acceptance(accepted)).toBeUndefined();

    const bounded = await begun(
      planWorkflow,
      undefined,
      {
        ...exploration,
        points: [
          { ...point, options: point.options.map((option) => ({ ...option, effect: 'change' })) },
        ],
      },
      [],
      { size: 'normal' },
      {
        ...preset,
        owner: { finalAcceptance: 'required', decidePointsWhenAbsent: true },
        agentBudget: { askOwnerAfterCalls: 4 },
        draft: { maxAutomaticChangePasses: 1 },
        verification: { maxDiscretionaryRoundsBySize: { normal: 1 } },
      },
    );
    handedOut(await bounded.reply('score', scores), 'draft');
    const full = {
      ...drafted.draft,
      design: {
        ...drafted.draft.design,
        requirements: [{ id: 'quiet', text: 'A quiet kettle.', scenarios: ['It brews.'] }],
        components: [{ id: 'kettle', purpose: 'Brew tea.', paths: ['src/tea.ts'] }],
      },
    };
    const normal = await begun(
      planWorkflow,
      undefined,
      exploration,
      [],
      { size: 'normal' },
      preset,
    );
    handedOut(await normal.reply('score', scores), 'draft');
    handedOut(await normal.reply('draft', { draft: full }), 'stress');
    expect(await normal.reply('stress', { run: 1, candidates: [] })).toMatchObject({
      status: 'done',
    });
    expect(fileOf(normal.filed).document).toMatchObject({
      size: 'normal',
      acceptance: { kind: 'waived' },
    });
    const first = handedOut(
      await bounded.reply('draft', {
        draft: full,
        applied: [{ point: 'f-1', at: 'workItem:010' }],
      }),
      'verify',
    );
    expect(first['discoverNewFindings']).toBe(true);
    const stopped = handedOut(await bounded.reply('verify', {}), 'budget');
    expect(stopped).toMatchObject({
      stop: { task: 'verify', reason: 'call limit' },
      agentAttempts: 4,
      missingProof: ['f-1'],
      points: [{ evidence: point.evidence }],
    });
    const replay = await bounded.engine.next(
      planWorkflow,
      bounded.puni,
      bounded.env,
      bounded.state,
    );
    expect(handedOut(replay, 'budget')).toEqual(stopped);
    const mandatory = handedOut(
      await bounded.reply('budget', { authorize: 'one-attempt' }),
      'verify',
    );
    expect(mandatory['discoverNewFindings']).toBe(false);
    expect(mandatory['digest']).not.toBe(first['digest']);
    const last = handedOut(
      await bounded.reply('verify', {
        digest: mandatory['digest'],
        checks: [{ point: 'f-1', holds: false, evidence: 'The work omits the quiet kettle.' }],
        noticed: [decision('Another cup', ['c1', 'c2'])],
      }),
      'review',
    );
    expect(last).toMatchObject({
      limits: { lastReview: true },
      choices: ['revise', 'abandon'],
      needsYou: [{ id: 'f-1', verification: { holds: false, draft: stopped['draftDigest'] } }],
    });
    expect(
      handedOut(
        await bounded.reply('review', { verdict: 'accept', digest: last['digest'] }),
        'review',
      )['choices'],
    ).not.toContain('accept');
    expect(bounded.filed).toHaveLength(0);
    expect(
      await bounded.reply('review', { verdict: 'abandon', digest: last['digest'], notes }),
    ).toMatchObject({ status: 'done' });
    expect(fileOf(bounded.filed).document).toMatchObject({
      plan: { goal: full.goal },
      agentAttempts: 5,
      discoveryAttempts: 1,
      stops: ['verify: call limit', 'verify: discovery round limit', 'stress: call limit'],
    });

    let elapsed = 0;
    const timed = await begun(
      planWorkflow,
      undefined,
      exploration,
      [],
      {},
      {
        ...preset,
        agentBudget: { askOwnerAfterHours: 1 },
      },
      () => new Date(Date.parse(at) + elapsed),
    );
    elapsed = 3_599_999;
    handedOut(await timed.reply('score', scores), 'draft');
    elapsed = 3_600_000;
    const retry = handedOut(await timed.reply('draft', {}), 'budget');
    expect(retry).toMatchObject({
      agentAttempts: 3,
      incomplete: true,
      stop: { task: 'draft', reason: 'elapsed time limit' },
    });

    const anchored = await begun(
      planWorkflow,
      undefined,
      {
        ...exploration,
        points: [
          { ...point, options: point.options.map((option) => ({ ...option, effect: 'change' })) },
        ],
      },
      [],
      {},
      {
        ...preset,
        owner: { finalAcceptance: 'required', decidePointsWhenAbsent: true },
        ownerReview: { maxRoundsBeforeDeciding: 3 },
      },
    );
    handedOut(await anchored.reply('score', scores), 'draft');
    const location = { point: 'f-1', at: 'workItem:010' };
    const check = handedOut(
      await anchored.reply('draft', { draft: full, applied: [location] }),
      'verify',
    );
    const confirms = {
      checks: [
        { point: 'f-1', holds: true, evidence: 'The kettle is specified in work item 010.' },
      ],
      noticed: [],
      anchors: [location],
    };
    const checked = handedOut(
      await anchored.reply('verify', { ...confirms, digest: check['digest'] }),
      'review',
    );
    handedOut(
      await anchored.reply('review', {
        verdict: 'revise',
        digest: checked['digest'],
        notes: 'Add a separate cup task.',
      }),
      'draft',
    );
    const kettle = full.workItems[0];
    if (!kettle) throw new Error('missing kettle work item');
    const unrelated = {
      ...full,
      workItems: [kettle, { ...kettle, number: '020', name: 'Choose cups' }],
    };
    const reused = handedOut(await anchored.reply('draft', { draft: unrelated }), 'review');
    expect(reused['digest']).not.toBe(checked['digest']);
    handedOut(
      await anchored.reply('review', {
        verdict: 'revise',
        digest: reused['digest'],
        notes: 'Specify the kettle material.',
      }),
      'draft',
    );
    const changedLeaf = {
      ...unrelated,
      workItems: unrelated.workItems.map((leaf) =>
        leaf.number === '010' ? { ...leaf, notes: 'Use stainless steel.' } : leaf,
      ),
    };
    const recheck = handedOut(await anchored.reply('draft', { draft: changedLeaf }), 'verify');
    expect(recheck['digest']).not.toBe(check['digest']);
    const verified = handedOut(
      await anchored.reply('verify', { ...confirms, digest: recheck['digest'] }),
      'review',
    );
    expect(verified['choices']).toEqual(['accept', 'abandon']);
    expect(
      await anchored.reply('review', { verdict: 'accept', digest: verified['digest'] }),
    ).toMatchObject({ status: 'done' });
    const proven = fileOf(anchored.filed).document;
    if (proven?.schema !== 'puni.plan/8' || proven.outcome !== 'accepted')
      throw new Error('missing accepted plan with anchored proof');
    expect(proven.proofs?.['f-1']).toMatchObject({
      anchor: 'workItem:010',
      draft: proven.points[0]?.verification?.draft,
    });
    expect(proven.proofs?.['f-1']?.identity).toMatch(/^[a-f0-9]{64}$/u);
    expect(judgeForm2Acceptance(proven)).toBeUndefined();
    const missing = { ...proven, proofs: {} };
    expect(
      judgeForm2Acceptance({ ...missing, acceptedDigest: acceptedForm2Digest(missing) }),
    ).toMatch(/f-1 needs a verification round/u);

    const evolving = await begun(
      planWorkflow,
      undefined,
      exploration,
      [],
      { size: 'normal' },
      { ...preset, ownerReview: { maxRoundsBeforeDeciding: 3 } },
    );
    handedOut(await evolving.reply('score', scores), 'draft');
    const lasting = {
      ...decision('Retire the old kettle', ['retire', 'keep']),
      evidence: ['It cannot be replaced.'],
    };
    const choices = [
      {
        ...lasting,
        options: lasting.options.map((option) => ({
          ...option,
          reversible: option.id === 'keep',
        })),
      },
    ];
    const added = handedOut(await evolving.reply('draft', { draft: full, choices }), 'score');
    expect(added['points']).toMatchObject([{ id: 'f-2' }]);
    const score = {
      point: 'f-2',
      impact: 85,
      rationale: 'Permanent.',
      other: 0,
      weights: [
        { option: 'retire', weight: 80 },
        { option: 'keep', weight: 20 },
      ],
    };
    const rescore = handedOut(await evolving.reply('score', { scores: [score] }), 'score');
    expect(rescore['points']).toMatchObject([{ id: 'f-1' }, { id: 'f-2' }]);
    const risks = handedOut(
      await evolving.reply('score', { scores: [...scores.scores, score] }),
      'ask',
    );
    expect(risks).toMatchObject({ size: 'risky', needsYou: [{ id: 'f-2' }, { id: 'f-1' }] });
    const design = handedOut(
      await evolving.reply('ask', {
        merges,
        decisions: [
          { point: 'f-1', outcome: 'chosen', option: 'k1', reason: 'Quiet.', said: 'words' },
          {
            point: 'f-2',
            outcome: 'chosen',
            option: 'keep',
            reason: 'Keep the spare.',
            said: 'words',
          },
        ],
      }),
      'design',
    );
    handedOut(
      await evolving.reply('design', { verdict: 'approve', digest: design['digest'] }),
      'stress',
    );
    const reviewed = handedOut(
      await evolving.reply('stress', { run: 1, candidates: [] }),
      'review',
    );
    handedOut(
      await evolving.reply('review', {
        verdict: 'revise',
        digest: reviewed['digest'],
        notes: 'Clarify the record title.',
      }),
      'draft',
    );
    const renamed = { ...full, record: { ...full.record, title: 'Office tea' } };
    const unchanged = handedOut(await evolving.reply('draft', { draft: renamed }), 'review');
    expect(unchanged['mergeAuthority']).toMatchObject(merges);
    handedOut(
      await evolving.reply('review', {
        verdict: 'revise',
        digest: unchanged['digest'],
        notes: 'Revise the design.',
      }),
      'draft',
    );
    const revised = {
      ...renamed,
      scope: { ...renamed.scope, includes: ['Tea and spare kettles.'] },
      design: { ...renamed.design, overview: 'Keep the spare kettle.' },
    };
    const permission = handedOut(await evolving.reply('draft', { draft: revised }), 'ask');
    expect(permission).toMatchObject({ needsYou: [], mergeAuthority: { scope: revised.scope } });
    const approval = permission['designApproval'] as { digest: string };
    expect(approval.digest).not.toBe(design['digest']);
    const final = handedOut(
      await evolving.reply('ask', { decisions: [], approvedDesign: approval.digest }),
      'review',
    );
    expect(final).toMatchObject({ limits: { lastReview: true }, choices: ['accept', 'abandon'] });
    expect(
      await evolving.reply('review', { verdict: 'accept', digest: final['digest'] }),
    ).toMatchObject({ status: 'done' });
    const risky = fileOf(evolving.filed).document;
    if (risky === undefined) throw new Error('missing risky plan');
    expect(risky).toMatchObject({ plan: { mayMerge: false } });
    expect(judgeForm2Acceptance(risky)).toBeUndefined();
  }, 20000);
});

// The adapter runs in its own Bun process so its Git protocol allowlist, forge and worktrees
// are private to this case. The transport wrapper sends only the accepted URL to the bare origin.
function checkLocalDelivery(
  filed: Extract<PuniPlanForm2, { schema: 'puni.plan/9'; outcome: 'accepted' }>,
  cases: readonly string[],
) {
  const scratch = mkdtempSync(join(tmpdir(), 'puni-delivery-'));
  roots.push(scratch);
  const root = join(scratch, 'checkout');
  const origin = join(scratch, 'origin.git');
  const bin = join(scratch, 'bin');
  const url = 'https://github.com/' + filed.deliveryTarget.repository;
  const pull = url + '/pull/1';
  const leaf = filed.plan.workItems[0];
  if (!leaf) throw new Error('missing filed leaf');
  mkdirSync(bin);
  runGit(scratch, ['init', '--bare', '-b', 'main', origin]);
  runGit(scratch, ['init', '-b', 'main', root]);
  runGit(root, ['config', 'user.name', 'fixture']);
  runGit(root, ['config', 'user.email', 'fixture@example.invalid']);
  runGit(root, ['commit', '--allow-empty', '-m', 'base']);
  const seed = Bun.spawnSync(['git', '-C', root, 'push', origin, 'main'], {
    env: { ...process.env, ...fixtureGitEnv, GIT_ALLOW_PROTOCOL: 'file' },
  });
  if (seed.exitCode !== 0) throw new Error(seed.stderr.toString());
  runGit(root, ['remote', 'add', 'origin', url]);
  writeRepositoryFile(root, 'src/tea.ts', 'export {};\n');
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-m', 'candidate']);
  writeRepositoryFile(root, 'unexpected.ts', 'export {};\n');
  runGit(root, ['add', 'unexpected.ts']);
  runGit(root, ['commit', '-m', 'unexpected change']);
  const git = Bun.which('git');
  if (!git) throw new Error('missing git');
  const script = (name: string, body: string) => {
    writeFileSync(join(bin, name), '#!/usr/bin/env bun\n' + body, { mode: 0o755 });
  };
  script(
    'git',
    `
    const args = process.argv.slice(2);
    const transport = args.some(arg => ['fetch', 'push', 'ls-remote'].includes(arg));
    const config = transport ? ['-c', 'url.' + process.env.ORIGIN + '.insteadOf=' + process.env.SOURCE_URL] : [];
    process.exit(Bun.spawnSync([${JSON.stringify(git)}, ...config, ...args], {
      stdin: 'inherit', stdout: 'inherit', stderr: 'inherit'
    }).exitCode);
  `,
  );
  script(
    'gh',
    `
    import { appendFileSync } from 'node:fs';
    const [group, action, head, ...args] = process.argv.slice(2);
    if (group !== 'pr') throw Error('expected gh pr');
    const git = (...args) => Bun.spawnSync([${JSON.stringify(git)}, '-C', process.env.ORIGIN, ...args]).stdout.toString().trim();
    const oid = git('rev-parse', '--verify', 'refs/heads/' + head);
    if (!oid) throw Error('PR head has not been pushed');
    appendFileSync(process.env.CALLS, JSON.stringify([action, head, oid, ...args]) + '\\n');
    const mode = process.env.CASE;
    if (action === 'checks' && args.includes('--required')) {
      console.log(JSON.stringify([{ name: 'gate', bucket: mode === 'red' ? 'fail' : 'pass' }]));
    } else if (action === 'view' && args.includes('.commits[-1].oid')) {
      console.log(oid);
    } else if (action === 'view' && args.includes('--json')) {
      const pr = { url: process.env.SOURCE_URL + '/pull/1', state: 'OPEN', baseRefName: mode === 'target' ? 'other' : 'main',
        headRefName: head, headRefOid: mode === 'head' ? '0'.repeat(40) : oid, isCrossRepository: false };
      console.log(JSON.stringify(Object.fromEntries(args[args.indexOf('--json') + 1].split(',').map(k => [k, pr[k]]))));
    } else throw Error('unexpected forge call');
  `,
  );
  for (const scenario of cases) {
    if (scenario === 'remote')
      runGit(root, ['remote', 'set-url', '--push', 'origin', url + '-other']);
    if (scenario === 'branch') {
      runGit(origin, ['branch', 'other', 'main']);
      runGit(origin, ['symbolic-ref', 'HEAD', 'refs/heads/other']);
    }
    const calls = join(scratch, scenario + '.jsonl');
    writeFileSync(calls, '');
    const answer = Bun.spawnSync(
      [
        process.execPath,
        '-e',
        `
      import { createGitLeafBuilds, createBunGit, createBunProcessRunner, createBuildGit, createRunSandboxes } from './libs/puni/shared/adapters/src/index';
      import { AsyncLocalStorageProviderSingleton } from '@langchain/core/singletons';
      import { createBuildHost } from './libs/puni/workflow/builtins/src/build-host';
      import { appendFileSync } from 'node:fs';
      const { root, filed, leaf, scenario, calls, pull } = JSON.parse(process.env.FIXTURE);
      const rev = ref => Bun.spawnSync(['git', '-C', root, 'rev-parse', ref]).stdout.toString().trim();
      const host = createBuildHost({
        recordsGit: createBunGit({ processRunner: createBunProcessRunner() }),
        git: {
          ...createBuildGit(),
          openPullRequest: async () => pull,
          mergePullRequest: async (_at, head, commit) => {
            appendFileSync(calls, JSON.stringify(['merge', head, commit]) + '\\n');
            return { merged: commit };
          },
        },
        leafBuilds: options => createGitLeafBuilds({ ...options, sandboxes: createRunSandboxes(), checksTimeLimit: 2000, checksPollMs: 10 }),
      });
      const config = {
        configurable: { puniExecution: { holder: 'fixture', dispatch: async apply => apply?.() } },
        executionInfo: { checkpointId: 'delivery' },
      };
      const env = { workspace: { root }, run: { runId: scenario } };
      const build = await AsyncLocalStorageProviderSingleton.runWithConfig(config, () =>
        host.leaves(filed, scenario, 'journal', env, {}));
      const commit = rev(scenario === 'unexpected' ? 'HEAD' : 'HEAD^');
      const paths = scenario === 'unexpected' ? [...leaf.touches, 'unexpected.ts']
        : scenario === 'misreported' ? [] : leaf.touches;
      try {
        console.log(JSON.stringify(await build.deliveries.deliver(leaf, {
          base: rev('HEAD~2'), commit, paths, commits: [commit], docsNone: [], points: [], pushes: []
        }, async () => undefined)));
      } catch (error) { console.log(JSON.stringify({ refused: error.message })); }
    `,
      ],
      {
        cwd: resolve(import.meta.dir, '../../../../..'),
        env: {
          ...process.env,
          ...fixtureGitEnv,
          PATH: bin + ':' + (process.env['PATH'] ?? ''),
          GIT_ALLOW_PROTOCOL: 'file',
          PUNI_STATE_HOME: scratch,
          ORIGIN: origin,
          SOURCE_URL: url,
          CASE: scenario,
          CALLS: calls,
          FIXTURE: JSON.stringify({ root, filed, leaf, scenario, calls, pull }),
        },
      },
    );
    if (answer.exitCode !== 0) throw new Error(answer.stderr.toString());
    const outcome = JSON.parse(answer.stdout.toString()) as Record<string, unknown>;
    const head = 'puni/leaves/' + scenario + '/' + leaf.number;
    const ref = Bun.spawnSync(
      [git, '-C', origin, 'for-each-ref', '--format=%(objectname)', 'refs/heads/' + head],
      {
        env: { ...process.env, ...fixtureGitEnv },
      },
    );
    expect(ref.exitCode).toBe(0);
    const oid = ref.stdout.toString().trim();
    const events = readFileSync(calls, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as string[]);
    if (scenario === 'remote' || scenario === 'branch') {
      expect(outcome['refused']).toContain('accepted source target');
      expect(oid).toBe('');
      expect(events).toEqual([]);
      if (scenario === 'remote') runGit(root, ['config', '--unset', 'remote.origin.pushurl']);
      if (scenario === 'branch') runGit(origin, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
      continue;
    }
    if (['unexpected', 'misreported'].includes(scenario)) {
      expect(outcome).toMatchObject({
        failure: 'the delivery exceeds the checked candidate or accepted leaf paths',
      });
      expect(oid).toBe('');
      expect(events).toEqual([]);
      continue;
    }
    expect(oid).toMatch(/^[0-9a-f]{40}$/u);
    const actions = ['view', 'checks', ...(scenario === 'red' ? [] : ['view'])];
    if (scenario === 'green' && filed.plan.mayMerge) actions.push('merge');
    expect(events.map((event) => event.slice(0, 3))).toEqual(
      actions.map((action) => [action, head, oid]),
    );
    if (scenario === 'red') expect(outcome['failure']).toContain('CI failed');
    else if (scenario !== 'green') expect(outcome['refused']).toContain('checked head');
    else expect(outcome).toEqual(filed.plan.mayMerge ? { delivered: oid } : { pending: pull });
  }
}

describe('[p10] source delivery reservations', () => {
  const sourceMergeGrant = {
    repository: 'Prosperous-Unification/puni-01',
    target: 'main',
    scope: 'routine-source-delivery',
    ownerDecisionRef: 'nav/decisions/source.md#instruction',
  };
  const preset = {
    schemaVersion: 2,
    owner: {
      sourceMergeGrant,
      decidePointsWhenAbsent: true,
      finalAcceptance: 'conditional-waiver',
      reviewDelegatedDecisionWhen: { impactAtLeastPercent: 70, confidenceBelowPercent: 70 },
    },
  };
  const exploration = {
    ...explored,
    points: [{ ...decision('Which kettle', ['k1', 'k2']), evidence: explored.facts }],
  };
  const scores = {
    scores: [
      {
        ...scored.scores[0],
        impact: 40,
        weights: [
          { option: 'k1', weight: 90 },
          { option: 'k2', weight: 10 },
        ],
      },
    ],
  };
  const runWith = (owner: object = {}, inputs: Record<string, string> = {}, settings = {}) =>
    begun(
      planWorkflow,
      undefined,
      exploration,
      [],
      {
        ...inputs,
        ...(Object.keys(owner).length > 0 && { 'settings-override': JSON.stringify({ owner }) }),
      },
      { ...preset, ...settings },
    );

  test('Review only, merge only and both holds', async () => {
    const { mayMerge: proposedMerge, ...sourceDraft } = drafted.draft;
    for (const holds of [
      { finalAcceptance: 'required' },
      {},
      { mergeReservation: 'owner' },
      { finalAcceptance: 'required', mergeReservation: 'owner' },
    ]) {
      const run = await runWith(holds);
      handedOut(await run.reply('score', scores), 'draft');
      const draft = holds.finalAcceptance
        ? { ...sourceDraft, mayMerge: proposedMerge }
        : sourceDraft;
      if (Object.keys(holds).length === 0)
        handedOut(await run.reply('draft', { draft: { ...draft, goal: 'Make tea.' } }), 'draft');
      const next = await run.reply('draft', { draft });
      if (holds.finalAcceptance) {
        let review = handedOut(next, 'review');
        if (holds.mergeReservation) {
          handedOut(
            await run.reply('review', {
              verdict: 'revise',
              digest: review['digest'],
              notes: 'Clarify the title.',
            }),
            'draft',
          );
          const record = { ...draft.record, title: 'Office tea' };
          review = handedOut(await run.reply('draft', { draft: { ...draft, record } }), 'review');
        }
        expect(review['draft']).toMatchObject({ mayMerge: !holds.mergeReservation });
        const replay = await run.engine.next(planWorkflow, run.puni, run.env, run.state);
        expect(handedOut(replay, 'review')).toEqual(review);
        const accept = { verdict: 'accept', digest: review['digest'] };
        await rejects(
          run.engine.submit(
            planWorkflow,
            run.puni,
            { ...run.env, actor: { kind: 'agent', id: 'assistant' } },
            { state: run.state, task: 'review', reply: accept },
          ),
          /person's to answer/u,
        );
        expect(run.filed).toHaveLength(0);
        expect(await run.reply('review', accept)).toMatchObject({ status: 'done' });
      } else expect(next).toMatchObject({ status: 'done' });
      const filed = fileOf(run.filed).document;
      if (!filed) throw new Error('missing accepted plan');
      expect(filed).toMatchObject({
        schema: 'puni.plan/9',
        outcome: 'accepted',
        acceptance: { kind: holds.finalAcceptance ? 'owner' : 'waived' },
        plan: { mayMerge: !holds.mergeReservation },
      });
      expect(filed).not.toHaveProperty('mergeDecision');
      expect(judgeForm2Acceptance(filed)).toBeUndefined();
      if (filed.schema !== 'puni.plan/9' || filed.outcome !== 'accepted')
        throw new Error('missing accepted source endpoint');
      const cases = holds.finalAcceptance
        ? holds.mergeReservation
          ? ['red', 'head', 'target', 'green']
          : ['remote', 'branch', 'unexpected', 'misreported', 'green']
        : ['green'];
      checkLocalDelivery(filed, cases);
    }
  }, 90_000);

  test('A routine plan with omitted selectors can be claimed and read in progress', async () => {
    const run = await runWith();
    handedOut(await run.reply('score', scores), 'draft');
    expect(await run.reply('draft', drafted)).toMatchObject({ status: 'done' });
    const [filing] = run.filed;
    ok(filing);
    const document = filing.document;
    ok(document.schema === 'puni.plan/9' && document.outcome === 'accepted');
    expect(document).toMatchObject({
      replaces: [],
      acceptance: { kind: 'waived' },
      plan: { mayMerge: true },
    });
    const root = '/w/demo-records';
    const path = 'nav/plans/020-confirmed/2031-01-01-tea.md';
    const committed = {
      [path]:
        '---\npuni-doc-type: record\nkind: plan\nstatus: 020-confirmed\n---\n' +
        filing.body +
        '\n```json puni-data\n' +
        JSON.stringify(document) +
        '\n```\n',
    };
    const memory = createMemoryHost(
      { '/w/demo/puni.json': formatRegistry('system-state', fixtureRemotes, 11) },
      {
        repositories: {
          [root]: { committed, remotes: { origin: ['/origin'] } },
          '/origin': { committed, bare: true },
          '/preset': { committed: { 'nav/settings/plan/default.json': JSON.stringify(preset) } },
        },
      },
    );
    const services = track(
      DiBag.createBuilder()
        .withInstalledModules([checkoutModule, recordsModule])
        .withServices(memory.services)
        .buildContainer(),
    );
    const recordsGit = services.resolve('git');
    const checkoutFiles = services.resolve('checkoutFiles');
    const beforeClaim = recordsGit.readFullHead(root);
    ok('text' in beforeClaim);
    let usesPreClaimSnapshot = false;
    let hasMovedLocally = false;
    let interrupt = true;
    let pushes = 0;
    let tamper: 'paths' | 'parent' | 'runs' | undefined;
    let checkedOutBranch = 'other';
    let upstream: 'present' | 'missing' | 'diverged' = 'present';
    const ports = {
      recordsGit: {
        ...recordsGit,
        fastForward: (...args) =>
          interrupt
            ? { failure: 'interrupted after publishing the claim' }
            : recordsGit.fastForward(...args),
        pushCommit: (...args) => {
          pushes++;
          return recordsGit.pushCommit(...args);
        },
        listCommitPaths: (...args) => {
          const actual = recordsGit.listCommitPaths(...args);
          if ('failure' in actual) return actual;
          if (tamper === 'paths') return { ...actual, paths: [...actual.paths, 'unrelated.md'] };
          if (tamper === 'parent') return { ...actual, parents: ['d'.repeat(40)] };
          return actual;
        },
        listCommitRuns: (...args) =>
          tamper === 'runs' ? { runs: ['run-build', 'other'] } : recordsGit.listCommitRuns(...args),
        readFullHead: (directory) =>
          directory === root && hasMovedLocally
            ? { text: 'a'.repeat(40) }
            : recordsGit.readFullHead(directory),
        containsCommit(directory, tip, ancestor) {
          if (ancestor === '@{upstream}') {
            if (upstream === 'missing') return { failure: 'No upstream configured' };
            if (upstream === 'diverged') return { holds: false };
          }
          const revision = ancestor === '@{upstream}' ? beforeClaim.text : ancestor;
          return recordsGit.containsCommit(directory, tip, revision);
        },
        listWorktrees: () => ({ worktrees: [{ path: root, branch: checkedOutBranch }] }),
      },
      checkoutFiles,
      checkoutRegistry: services.resolve('checkoutRegistry'),
      recordsCatalog: services.resolve('recordsCatalog'),
      judgeBuildable: () => [],
      remoteRecords: {
        read: (directory, work) => {
          const tip = recordsGit.fetchDefaultBranch(directory, 'origin');
          ok('commit' in tip);
          const revision = usesPreClaimSnapshot ? beforeClaim.text : tip.commit;
          expect(recordsGit.addDetachedWorktree(directory, '/read', revision)).toEqual({
            changed: true,
          });
          try {
            return work(checkoutFiles.open('/read', 'system-records'));
          } finally {
            recordsGit.removeWorktree(directory, '/read', { force: true });
          }
        },
      },
    } satisfies Omit<PuniBuildHostRequirements, 'git' | 'leafBuilds'>;
    const build = createBuildHost(ports as unknown as PuniBuildHostRequirements);
    const first = testEnv('/w/demo', {
      run: { runId: 'run-build', workflow: 'build', startedAt: at },
    });
    const competing = testEnv('/w/demo', {
      run: { runId: 'run-other', workflow: 'build', startedAt: at },
    });
    await rejects(build.moveTo(path, '030-in-progress', first), /confirmed plan it just read/u);
    const unbound = testEnv('/w/demo');
    await build.readPlan(path, unbound);
    await rejects(build.moveTo(path, '030-in-progress', unbound), /requires a run/u);
    expect(recordsGit.readFullHead(root)).toEqual(beforeClaim);
    await build.readPlan(path, first);
    await build.readPlan(path, competing);
    await rejects(
      async () => build.moveTo(path, '030-in-progress', first),
      /default branch must be checked out/u,
    );
    expect(recordsGit.fetchDefaultBranch(root, 'origin')).toMatchObject({
      commit: beforeClaim.text,
    });
    checkedOutBranch = 'main';
    for (const problem of ['missing', 'diverged'] as const) {
      upstream = problem;
      await rejects(
        async () => build.moveTo(path, '030-in-progress', first),
        problem === 'missing' ? /has no upstream/u : /upstream diverged/u,
      );
      expect(recordsGit.fetchDefaultBranch(root, 'origin')).toMatchObject({
        commit: beforeClaim.text,
      });
      expect(recordsGit.readFullHead(root)).toEqual(beforeClaim);
    }
    upstream = 'present';
    hasMovedLocally = true;
    await rejects(
      async () => build.moveTo(path, '030-in-progress', first),
      /local records branch moved/u,
    );
    hasMovedLocally = false;
    const destination = path.replace('020-confirmed', '030-in-progress');
    memory.nodes.set(root + '/' + destination, 'Local work');
    await rejects(
      async () => build.moveTo(path, '030-in-progress', first),
      /local changes prevent fast-forwarding/u,
    );
    expect(recordsGit.fetchDefaultBranch(root, 'origin')).toMatchObject({
      commit: beforeClaim.text,
    });
    expect(memory.nodes.get(root + '/' + destination)).toBe('Local work');
    memory.nodes.delete(root + '/' + destination);
    expect(pushes).toBe(0);
    await rejects(build.moveTo(path, '030-in-progress', first), /interrupted after publishing/u);
    expect(pushes).toBe(1);
    expect(recordsGit.readFullHead(root)).toEqual(beforeClaim);
    const published = recordsGit.fetchDefaultBranch(root, 'origin');
    ok('commit' in published);
    expect(recordsGit.listCommitRuns(root, published.commit)).toEqual({ runs: ['run-build'] });
    interrupt = false;
    await rejects(
      async () => build.moveTo(path, '030-in-progress', competing),
      /changed before the build claimed it/u,
    );
    const resumed = createBuildHost(ports as unknown as PuniBuildHostRequirements);
    const retry = testEnv('/w/demo', {
      run: { runId: 'run-build', workflow: 'build', startedAt: at },
    });
    await resumed.readPlan(path, retry);
    for (const mismatch of ['runs', 'paths', 'parent'] as const) {
      tamper = mismatch;
      await rejects(
        resumed.moveTo(path, '030-in-progress', retry),
        /changed before the build claimed it/u,
      );
      expect(recordsGit.readFullHead(root)).toEqual(beforeClaim);
    }
    tamper = undefined;
    memory.nodes.set(root + '/' + destination, 'Unrelated local work');
    await rejects(resumed.moveTo(path, '030-in-progress', retry), /local changes/u);
    expect(memory.nodes.get(root + '/' + destination)).toBe('Unrelated local work');
    memory.nodes.delete(root + '/' + destination);
    const moved = await resumed.moveTo(path, '030-in-progress', retry);
    expect(moved).toBe(destination);
    expect(pushes).toBe(1);
    expect(recordsGit.readFullHead(root)).toEqual({ text: published.commit });
    expect(recordsGit.fetchDefaultBranch(root, 'origin')).toEqual(published);
    expect(await build.readPlan(moved, first)).toMatchObject({
      status: '030-in-progress',
      document,
    });
    expect(await build.publishSavedReport(moved, document.acceptedDigest, first)).toBeUndefined();
    usesPreClaimSnapshot = true;
    await rejects(
      build.publishSavedReport(moved, document.acceptedDigest, first),
      /no matching published claim/u,
    );
  });

  test('Proven fallback and reserved predecessor', async () => {
    const original = await begun(
      planWorkflow,
      undefined,
      {
        facts: [],
        points: exploration.points.map((point) => ({
          ...point,
          options: point.options.map((option) => ({ ...option, effect: 'change' })),
        })),
      },
      [],
      {},
      {
        ...preset,
        owner: {
          decidePointsWhenAbsent: true,
          finalAcceptance: 'required',
          mergeReservation: 'owner',
        },
      },
    );
    handedOut(await original.reply('score', scores), 'draft');
    const anchor = { point: 'f-1', at: 'workItem:010' };
    const firstCheck = handedOut(
      await original.reply('draft', { ...drafted, applied: [anchor] }),
      'verify',
    );
    const check = {
      checks: [{ point: 'f-1', holds: true, evidence: 'Item 010 brews tea.' }],
      noticed: [],
    };
    const review = handedOut(
      await original.reply('verify', { ...check, anchors: [anchor], digest: firstCheck['digest'] }),
      'review',
    );
    await original.reply('review', { verdict: 'accept', digest: review['digest'] });
    const accepted = fileOf(original.filed).document;
    if (
      accepted?.schema !== 'puni.plan/9' ||
      accepted.outcome !== 'accepted' ||
      accepted.acceptance.kind !== 'owner'
    )
      throw new Error('missing accepted fixture');
    const { deliveryTarget, acceptedDigest, ...old } = accepted;
    expect(deliveryTarget.branch).toBe('main');
    expect(acceptedDigest).toHaveLength(64);
    for (const reservation of ['fallback', 'explicit', 'ambiguous', 'pinned']) {
      const by = accepted.acceptance.by;
      const mergeDecision =
        reservation === 'explicit'
          ? {
              by: 'person' as const,
              words: 'I will merge.',
              round: old.rounds.at(-1)?.id ?? 'missing',
            }
          : undefined;
      const proposal = { ...old.plan, mayMerge: false };
      const evidence = {
        ...old,
        schema: 'puni.plan/8' as const,
        settings: {},
        plan: proposal,
        proofs: reservation === 'ambiguous' ? undefined : old.proofs,
        ...(mergeDecision && { mergeDecision }),
      };
      const digest = acceptedForm2Digest(evidence);
      const approval = {
        acceptance: { kind: 'owner' as const, digest, by },
        reviews: [{ verdict: 'accept' as const, digest, by, at }],
      };
      const predecessor =
        reservation === 'ambiguous'
          ? {
              ...old,
              schema: 'puni.plan/7',
              plan: proposal,
              settings: {},
              ...approval,
              stops: undefined,
              proofs: undefined,
              agentAttempts: undefined,
              discoveryAttempts: undefined,
            }
          : { ...evidence, ...approval, acceptedDigest: digest };
      const selectedPlan = reservation === 'pinned' ? accepted : predecessor;
      const body = '\n```json puni-data\n' + JSON.stringify(selectedPlan) + '\n```\n';
      const selected = 'nav/plans/020-confirmed/2031-01-01-tea.md';
      const ref = { path: 'nav/plans/2031-01-01-tea.md', digest: sha256(body) };
      const host = planningHost(undefined, [], {
        ...preset,
        owner: { ...preset.owner, requireInterviewApproval: reservation === 'pinned' },
      });
      const pin = await host.puni.navigator.planning.pin.plan({ input: {}, env: host.env });
      const state = 'adopt.sqlite';
      const selectedBase = pin.output.settings.commit;
      ok(selectedBase);
      let filingRevision = { base: selectedBase, commit: 'f'.repeat(40) };
      let publications = 0;
      const sdk: PuniPlanSdk = {
        ...host.puni,
        burokrat: {
          record: {
            ...host.puni.burokrat.record,
            current: () => Promise.resolve({ output: [{ path: selected, ref }] }),
            publish: (call) => {
              publications += 1;
              return host.puni.burokrat.record.publish(call);
            },
            file: async (call) => {
              const { output } = await host.puni.burokrat.record.file(call);
              return {
                output: {
                  ...output,
                  ...filingRevision,
                  predecessors: [ref.path],
                },
              };
            },
          },
        },
      };
      const inputs = { goal: proposal.goal, supersedes: selected, 'adopt-digest': ref.digest };
      const start = await host.engine
        .start(planWorkflow, sdk, { inputs, state, env: host.env })
        .catch((cause: unknown) => String(cause));
      expect(start).toMatchObject({ status: 'needs_agent', tasks: [{ task: 'read-adoption' }] });
      const submit = (task: string, reply: unknown) =>
        host.engine.submit(planWorkflow, sdk, host.env, { state, task, reply });
      handedOut(await submit('read-adoption', { body: body + ' ' }), 'read-adoption');
      let end = await submit('read-adoption', { body });
      if (reservation !== 'fallback') {
        const ask = handedOut(end, 'ask');
        expect(ask['mergeAuthority']).toMatchObject({ scope: proposal.scope });
        const resumed = await host.engine.next(planWorkflow, sdk, host.env, state);
        expect(handedOut(resumed, 'ask')).toEqual(ask);
        expect(ask['predecessor']).toEqual(ref);
        const merges = { by: 'puni', words: 'Release merge for this tea plan.' };
        if (reservation === 'pinned') {
          await rejects(
            host.engine.submit(
              planWorkflow,
              sdk,
              { ...host.env, actor: { kind: 'agent', id: 'worker' } },
              {
                state,
                task: 'ask',
                reply: { digest: ref.digest, merges },
              },
            ),
            /person's to answer/u,
          );
        }
        handedOut(await submit('ask', { digest: 'other', merges }), 'ask');
        end = await submit('ask', { digest: ref.digest, merges });
      }
      if (reservation === 'pinned') {
        handedOut(end, 'follow');
        const summary = handedOut(await submit('follow', understood()), 'feel');
        end = await submit('feel', { verdict: 'good', said: 'words', digest: summary['digest'] });
      }
      if (reservation === 'ambiguous') {
        const verify = handedOut(end, 'verify');
        end = await submit('verify', { ...check, digest: verify['digest'] });
      }
      expect(end).toMatchObject({ status: 'done' });
      const successor = fileOf(host.filed).document;
      if (successor?.schema !== 'puni.plan/9' || successor.outcome !== 'accepted')
        throw new Error('missing successor');
      expect(successor.plan.record.title).toBe('Adopt ' + proposal.record.title);
      expect(successor.plan.workItems).toEqual(proposal.workItems);
      const choices = (points: readonly PuniWorkflowPoint[]) =>
        points.map((point) => ({ ...point, verification: undefined }));
      expect(choices(successor.points)).toEqual(choices(accepted.points));
      expect(successor.points[0]?.verification?.holds).toBe(true);
      if (reservation !== 'ambiguous') {
        expect(successor.proofs?.['f-1']?.round).toBe(accepted.proofs?.['f-1']?.round);
        expect(successor.proofs?.['f-1']?.anchor).toBe(anchor.at);
      }
      expect(successor.rounds.slice(0, old.rounds.length)).toEqual([...old.rounds]);
      expect(successor.replaces).toEqual([ref]);
      expect(successor.plan.mayMerge).toBe(true);
      expect(successor.plan.dispositions).toContainEqual({
        from: { ref, workItem: '010' },
        items: ['010'],
        outcome: 'became',
        reason: 'Carry the accepted work into the successor.',
      });
      if (reservation === 'fallback') expect(successor.mergeDecision).toBeUndefined();
      else {
        expect(successor.mergeDecision?.words).toBe('Release merge for this tea plan.');
        expect(successor.rounds.find((r) => r.id === successor.mergeDecision?.round)).toMatchObject(
          { actor: by, node: 'ask', made: { kind: 'handedOut' } },
        );
      }
      expect(judgeForm2Acceptance(successor)).toBeUndefined();
      if (reservation === 'fallback') {
        const path = 'nav/plans/020-confirmed/2031-01-01-adopt-tea.md';
        const title = successor.plan.record.title;
        const homonym = path.replace('2031-01-01', '2031-01-02');
        const { strictnessSettings, values } = pin.output.settings;
        const request = digestOfDraft({
          goal: inputs.goal,
          deliveryTarget: successor.deliveryTarget,
          settings: { strictnessSettings, values },
        });
        const selector = selected + '#' + ref.digest + '@' + request;
        const listedPaths = [homonym, path];
        const linked = {
          ...sdk,
          navigator: {
            ...sdk.navigator,
            plan: {
              ...sdk.navigator.plan,
              export: ({ input }: { input: { path: string } }) => {
                if (input.path === selector + '@' + homonym) refuseCall('different linked record');
                expect([selector, selector + '@' + path]).toContain(input.path);
                return Promise.resolve({ output: { settings: { name: title } } });
              },
            },
          },
          burokrat: {
            record: {
              ...sdk.burokrat.record,
              current: () =>
                Promise.resolve({
                  output: listedPaths.map((path) => ({
                    path,
                    ref: { path, digest: sha256(title) },
                    title,
                  })),
                }),
            },
          },
        };
        const retry = await host.engine.start(planWorkflow, linked, {
          inputs,
          state: 'retry.sqlite',
          env: host.env,
        });
        expect(retry).toMatchObject({ status: 'done', outputs: { published: { path } } });
        listedPaths.pop();
        const unrelated = await host.engine.start(planWorkflow, linked, {
          inputs,
          state: 'unrelated.sqlite',
          env: host.env,
        });
        expect(unrelated).toMatchObject({ status: 'failed', task: 'context' });
        const otherBase = '0'.repeat(40);
        for (const [name, revision] of Object.entries({
          moved: { ...filingRevision, base: otherBase },
          staleNoOp: { base: otherBase, commit: otherBase },
          currentNoOp: { base: selectedBase, commit: selectedBase },
        })) {
          const racing = 'race-' + name + '.sqlite';
          handedOut(
            await host.engine.start(planWorkflow, sdk, { inputs, state: racing, env: host.env }),
            'read-adoption',
          );
          filingRevision = revision;
          const lost = await host.engine.submit(planWorkflow, sdk, host.env, {
            state: racing,
            task: 'read-adoption',
            reply: { body },
          });
          expect(lost).toMatchObject({ status: 'failed', task: 'publish' });
          expect(publications).toBe(1);
        }
      }
    }
  }, 20000);

  test('Changed scope and independent approval stops', async () => {
    const legacyExpansion = async () => {
      const run = await begun(planWorkflow, undefined, exploration);
      handedOut(await run.reply('score', scores), 'draft');
      const review = handedOut(await run.reply('draft', drafted), 'review');
      const merges = { by: 'puni', words: 'Merge the tea source.' };
      handedOut(
        await run.reply('review', {
          verdict: 'revise',
          digest: review['digest'],
          notes: 'Add cups.',
          merges,
        }),
        'draft',
      );
      const scope = { ...drafted.draft.scope, includes: ['Tea and cups.'] };
      const ask = handedOut(
        await run.reply('draft', { draft: { ...drafted.draft, scope } }),
        'ask',
      );
      expect(ask['mergeAuthority']).toMatchObject({ scope, default: 'person' });
      const changed = handedOut(
        await run.reply('ask', {
          decisions: [],
          merges: { ...merges, words: 'Merge the tea and cup source.' },
        }),
        'review',
      );
      expect(changed['draft']).toMatchObject({ scope, mayMerge: true });
    };
    await legacyExpansion();
    const run = await runWith({ finalAcceptance: 'required' });
    handedOut(await run.reply('score', scores), 'draft');
    const original = handedOut(await run.reply('draft', drafted), 'review');
    expect(original['draft']).toMatchObject({ mayMerge: true });
    handedOut(
      await run.reply('review', {
        verdict: 'revise',
        digest: original['digest'],
        notes: 'Include cups.',
      }),
      'draft',
    );
    const expanded = {
      ...drafted.draft,
      workItems: drafted.draft.workItems.map((leaf) => ({
        ...leaf,
        touches: [...leaf.touches, 'src/cup.ts'],
      })),
    };
    const permission = handedOut(await run.reply('draft', { draft: expanded }), 'ask');
    expect(permission['mergeAuthority']).toMatchObject({
      scope: expanded.scope,
      work: [{ delivery: 'pr', touches: expanded.workItems[0]?.touches }],
    });
    handedOut(await run.reply('ask', { decisions: [] }), 'ask');
    const merges = { by: 'puni', words: 'Merge the tea and cup changes.' };
    const review = handedOut(await run.reply('ask', { decisions: [], merges }), 'review');
    expect(review['digest']).not.toEqual(original['digest']);
    expect(
      await run.reply('review', { verdict: 'accept', digest: review['digest'] }),
    ).toMatchObject({ status: 'done' });
    const accepted = fileOf(run.filed).document;
    if (!accepted) throw new Error('missing expanded plan');
    expect(accepted).toMatchObject({ mergeDecision: merges, plan: { mayMerge: true } });
    expect(judgeForm2Acceptance(accepted)).toBeUndefined();
  }, 20000);

  test('Existing approval, interview and budget stops', async () => {
    const risky = await runWith({}, { size: 'risky' });
    const riskQuestions = handedOut(
      await risky.reply('score', { scores: [{ ...scores.scores[0], impact: 90 }] }),
      'ask',
    );
    expect(riskQuestions['needsYou']).toMatchObject([{ id: 'f-1' }]);
    handedOut(
      await risky.reply('ask', {
        merges: { by: 'puni', words: 'Merge the approved tea work.' },
        decisions: [
          { point: 'f-1', outcome: 'chosen', option: 'k1', said: 'words', reason: 'Quiet.' },
        ],
      }),
      'draft',
    );
    const design = {
      ...drafted.draft.design,
      requirements: [{ id: 'quiet', text: 'Quiet.', scenarios: ['Brew.'] }],
      components: [{ id: 'kettle', purpose: 'Brew.', paths: ['src/tea.ts'] }],
    };
    const approval = handedOut(
      await risky.reply('draft', { draft: { ...drafted.draft, design, workItems: [] } }),
      'design',
    );
    expect(risky.filed).toHaveLength(0);
    handedOut(
      await risky.reply('design', { verdict: 'approve', digest: approval['digest'] }),
      'draft',
    );
    const firstLeaves = handedOut(
      await risky.reply('draft', { draft: { ...drafted.draft, design } }),
      'ask',
    );
    expect(firstLeaves['mergeAuthority']).toMatchObject({
      default: 'person',
      work: [{ delivery: 'pr', touches: ['src/tea.ts'] }],
    });

    const interview = await runWith({ requireInterviewApproval: true });
    handedOut(await interview.reply('score', scores), 'follow');
    const followed = await interview.reply('follow', understood());
    handedOut(followed, 'ask');
    handedOut(await interview.reply('ask', { decisions: [] }), 'follow');
    const summary = handedOut(await interview.reply('follow', understood()), 'feel');
    handedOut(
      await interview.reply('feel', {
        verdict: 'good',
        said: 'reading',
        digest: summary['digest'],
      }),
      'feel',
    );
    expect(interview.filed).toHaveLength(0);
    const bounded = await runWith({}, {}, { agentBudget: { askOwnerAfterCalls: 2 } });
    const budget = handedOut(await bounded.reply('score', scores), 'budget');
    expect(budget).toMatchObject({ stop: { task: 'draft', reason: 'call limit' } });
    expect(bounded.filed).toHaveLength(0);
  }, 20000);
});
