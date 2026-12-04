import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  removeScratchDirectoriesAfterEach,
  runGit,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import { type InProcessPuni, openInProcessPuni } from './in-process.test-host';
import { makeStateRepository } from './repository.test-host';

const scratchDirectories = removeScratchDirectoriesAfterEach();

let puni: InProcessPuni;

beforeAll(() => {
  puni = openInProcessPuni();
});

afterAll(async () => {
  await puni.close();
});

describe('puni workflow in process, over the real composition', () => {
  test('lists the workflows this puni ships, and refuses one it does not', async () => {
    const cwd = scratchDirectories.createDirectory('puni-workflow-');

    const listed = await puni.run(['workflow', 'list', '--json'], cwd);
    const refused = await puni.run(['w', 'run', 'nope', '--state', 'run.json'], cwd);

    expect([listed.code, listed.stderr]).toEqual([0, '']);
    expect(Array.isArray(JSON.parse(listed.stdout))).toBe(true);
    expect(refused).toMatchObject({ code: 2, stdout: '' });
    expect(refused.stderr).toStartWith('error: there is no workflow nope; the workflows: ');
  });

  test('init-repo runs to done: the pair created, the skills installed, the check passing', async () => {
    const parent = scratchDirectories.createDirectory('puni-init-repo-');
    const state = join(parent, 'shop');
    mkdirSync(state);
    runGit(parent, ['init', '-q', '-b', 'main', state]);

    const run = await puni.run(
      [
        'workflow',
        'run',
        'init-repo',
        '--state',
        '../init.sqlite',
        '--input',
        'name=shop',
        '--input',
        'owner=acme',
      ],
      state,
    );

    expect([run.code, run.stderr]).toEqual([0, '']);
    expect(JSON.parse(run.stdout)).toEqual({
      runId: expect.any(String) as unknown,
      status: 'done',
      outputs: {
        repositories: {
          state: 'https://github.com/acme/shop',
          records: 'https://github.com/acme/shop-records',
        },
        installedSkills: ['.agents', '.claude'].flatMap((directory) =>
          [
            'puni-findings',
            'puni-assessment',
            'puni-init-repo',
            'puni-inspect',
            'puni-intent',
            'puni-plan',
            'puni-build',
            'puni-review',
            'puni-workflow',
          ].map((skill) => `${directory}/skills/${skill}/SKILL.md`),
        ),
        checkSummary: expect.stringMatching(/^system-state, \d+ rules$/u) as unknown,
      },
    });
    expect(existsSync(join(parent, 'shop-records', 'AGENTS.md'))).toBe(true);
    expect(existsSync(join(parent, 'init.sqlite'))).toBe(true);
    for (const directory of ['.agents', '.claude']) {
      expect(existsSync(join(state, directory, 'skills/puni-findings/SKILL.md'))).toBe(true);
    }
    expect(readFileSync(join(state, 'AGENTS.md'), 'utf8')).toContain('a skill in `.agents/skills`');
  });

  test('init-repo answers failed, naming the summary, when the check finds something', async () => {
    const parent = scratchDirectories.createDirectory('puni-init-repo-');
    const state = join(parent, 'shop');
    mkdirSync(state);

    const run = await puni.run(
      [
        'workflow',
        'run',
        'init-repo',
        '--state',
        '../init.sqlite',
        '--input',
        'name=shop',
        '--input',
        'owner=acme',
      ],
      state,
    );

    expect(run.code).toBe(1);
    expect(JSON.parse(run.stdout)).toMatchObject({ status: 'blocked', task: 'check', attempt: 1 });
    expect((JSON.parse(run.stdout) as { reason: string }).reason).toStartWith(
      'the check found findings: ',
    );
  });

  /** A governed pair with a commit each, and a driver of one run of `workflow` in it. */
  async function planning({
    workflow = 'quick-plan',
    inputs = [],
  }: { workflow?: string; inputs?: string[] | ((parent: string) => string[]) } = {}) {
    const parent = scratchDirectories.createDirectory('puni-plan-');
    const given = typeof inputs === 'function' ? inputs(parent) : inputs;
    const state = join(parent, 'shop');
    mkdirSync(state);
    runGit(parent, ['init', '-q', '-b', 'main', state]);
    const init = ['--state', '../init.sqlite', '--input', 'name=shop', '--input', 'owner=acme'];
    await puni.run(['workflow', 'run', 'init-repo', ...init], state);
    runGit(parent, ['init', '-q', '-b', 'main', join(parent, 'shop-records')]);
    for (const repository of [state, join(parent, 'shop-records')]) {
      runGit(repository, ['add', '-A']);
      runGit(repository, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'Start']);
    }
    const at = ['--state', '../plan.sqlite'];
    const answerOf = (run: { stdout: string }) =>
      JSON.parse(run.stdout) as {
        status: string;
        refused?: { reason: string };
        tasks?: { task: string; performer: string; input: Record<string, unknown> }[];
        outputs?: { filed?: { path: string }; report?: string };
      };
    let shown: ReturnType<typeof answerOf> | undefined;
    /** Submits `reply`; one of `verify` names the digest its ticket shows, unless it names another. */
    const submit = async (task: string, reply: object) => {
      const digest = task === 'verify' ? shown?.tasks?.[0]?.input['digest'] : undefined;
      writeFileSync(join(parent, 'reply.json'), JSON.stringify({ digest, ...reply }));
      const named = ['--task', task, '--result', '../reply.json'];
      shown = answerOf(await puni.run(['workflow', 'submit', ...at, ...named], state));
      return shown;
    };
    const started = answerOf(
      await puni.run(
        [
          'workflow',
          'run',
          workflow,
          ...at,
          ...['goal=Sell tea', ...given]
            .filter((input) => workflow === 'quick-plan' || !input.startsWith('goal='))
            .flatMap((input) => ['--input', input]),
        ],
        state,
      ),
    );
    const accept = (ticket: { tasks?: { input: Record<string, unknown> }[] }) =>
      submit('accept', { verdict: 'accept', digest: ticket.tasks?.[0]?.input['digest'] });
    const filedText = (done: { outputs?: { filed?: { path: string } } }) =>
      readFileSync(join(parent, 'shop-records', done.outputs?.filed?.path ?? ''), 'utf8');
    return {
      started,
      state,
      submit,
      accept,
      filedText,
      records: join(parent, 'shop-records'),
      plans: join(parent, 'shop-records/nav/plans'),
    };
  }
  const draft = {
    title: 'Sell tea',
    topics: 'shop',
    summary: 'The shop sells tea.',
    body: '# Sell tea\n\n## Goal\n\nTea is sold.\n\n## Work\n\n- Sell it.\n',
  };
  const option = (id: string, effect: 'change' | 'none', reversible = true) => ({
    id,
    text: `Do ${id}.`,
    consequences: `Then ${id}.`,
    effect,
    reversible,
  });
  const candidate = (title: string) => ({
    kind: 'bug',
    title,
    criteria: ['fits-the-facts'],
    evidence: ['shop.ts:1 sells milk'],
    options: [option('a', 'change'), option('b', 'none')],
  });
  const score = (point: string, impact: number) => ({
    point,
    impact,
    rationale: 'Tea is the goal.',
    weights: [
      { option: 'a', weight: 9 },
      { option: 'b', weight: 1 },
    ],
    other: 0,
  });
  const body = (line: string) => ({ ...draft, body: `${draft.body}- ${line}\n` });
  /** Drafts, then finds `titles` in the first run and nothing in the second, and scores them. */
  async function stressed(
    run: Awaited<ReturnType<typeof planning>>,
    impacts: Record<string, number>,
  ) {
    await run.submit('draft', { draft });
    await run.submit('find', { run: 1, candidates: Object.keys(impacts).map(candidate) });
    await run.submit('merge', { duplicates: [] });
    await run.submit('find', { run: 2, candidates: [] });
    return run.submit('score', {
      scores: Object.values(impacts).map((impact, index) =>
        score(`f-${String(index + 1)}`, impact),
      ),
    });
  }

  test('quick-plan asks the owner, takes feedback, redrafts a plan it could not file, and files the accepted one', async () => {
    const run = await planning({ inputs: ['stress=off'] });
    const { submit, accept } = run;

    const neither = await submit('draft', {});
    const shapeless = await submit('draft', { draft: { ...draft, body: 'Tea.' } });
    const headed = await submit('draft', {
      draft: { ...draft, body: `${draft.body}\n## Stress test\n` },
    });
    const asked = await submit('draft', {
      questions: [{ question: 'Which tea?', recommendation: 'Green', alternative: 'Black' }],
    });
    const short = await submit('answer', { answers: [] });
    const answered = await submit('answer', { answers: ['Green'] });
    const drafted = await submit('draft', { draft: { ...draft, topics: 'a,b,c,d,e,f' } });
    const silent = await submit('accept', { verdict: 'change' });
    const stale = await submit('accept', { verdict: 'accept', digest: 'old' });
    const sentBack = await submit('accept', { verdict: 'change', feedback: 'Say why.' });
    const again = await submit('draft', { draft: { ...draft, topics: 'a,b,c,d,e,f' } });
    const unfiled = await accept(again);
    const done = await accept(await submit('draft', { draft }));

    expect(run.started.tasks).toMatchObject([{ task: 'draft', input: { goal: 'Sell tea' } }]);
    expect(neither.refused?.reason).toBe('the reply must hold either questions or a draft');
    expect(shapeless.refused?.reason).toBe('the body does not start with the line "# Sell tea"');
    expect(headed.refused?.reason).toContain('puni writes the heading "Stress test"');
    expect(asked.tasks).toMatchObject([{ task: 'answer', performer: 'person' }]);
    expect(short.refused?.reason).toBe('there are 1 questions and 0 answers');
    expect(answered.tasks).toMatchObject([
      { task: 'draft', input: { answers: [{ question: 'Which tea?', answer: 'Green' }] } },
    ]);
    expect(drafted.tasks).toMatchObject([{ task: 'accept', performer: 'person' }]);
    expect(silent.refused?.reason).toBe('a draft sent back needs decisions or feedback');
    expect(stale.refused?.reason).toContain('the digest is not the one');
    expect(sentBack.tasks).toMatchObject([{ task: 'draft', input: { feedback: 'Say why.' } }]);
    expect(unfiled.tasks?.[0]?.task).toBe('draft');
    expect(unfiled.tasks?.[0]?.input['feedback']).toContain('could not be filed');
    expect(done.status).toBe('done');
    expect(done.outputs?.filed?.path).toMatch(/^nav\/plans\/.*-sell-tea\.md$/u);
    expect(run.filedText(done)).toEndWith(`${draft.body}\n## Stress test\n\nOff.\n`);
  });

  test('quick-plan stress-tests its draft, makes the settled change, sees it made, and files every resolution', async () => {
    const run = await planning();
    const found = await stressed(run, { Milk: 5, Crumb: 2 });
    const unclaimed = await run.submit('draft', { draft: body('No milk.') });
    const applied = await run.submit('draft', {
      draft: body('No milk.'),
      applied: [{ point: 'f-1', at: 'Work' }],
    });
    const seen = await run.submit('verify', {
      checks: [{ point: 'f-1', holds: true, evidence: 'the last line' }],
      noticed: [],
    });
    const done = await run.accept(seen);

    expect(found.tasks).toMatchObject([{ task: 'draft', input: { changes: [{ id: 'f-1' }] } }]);
    expect(unclaimed.refused?.reason).toBe('the reply leaves out f-1');
    expect(applied.tasks).toMatchObject([{ task: 'verify', input: { points: [{ id: 'f-1' }] } }]);
    expect(seen.tasks).toMatchObject([
      { task: 'accept', input: { needsYou: [], resolved: [{ id: 'f-1' }, { id: 'f-2' }] } },
    ]);
    const text = run.filedText(done);
    expect(text).toContain('- No milk.\n\n## Stress test\n\n### f-1 Milk');
    expect(text).toContain('- Resolution: chosen: Do a. (rule: ');
    expect(text).toContain('- Verified: yes; the last line');
    expect(text).toContain('- Resolution: noted (rule: its impact 2 is below 3)');
  });

  test('quick-plan keeps important points for the owner, and is accepted only with each resolved and done', async () => {
    const run = await planning();
    const asked = await stressed(run, { Milk: 8 });
    const early = await run.accept(asked);
    const both = await run.submit('accept', {
      verdict: 'accept',
      digest: asked.tasks?.[0]?.input['digest'],
      feedback: 'Fine.',
    });
    const other = { point: 'f-1', outcome: 'other', text: 'Sell both.', reason: 'More.' };
    const decided = await run.submit('accept', { verdict: 'change', decisions: [other] });
    const applied = await run.submit('draft', {
      draft: body('Both.'),
      applied: [{ point: 'f-1', at: 'Work' }],
    });
    const missing = { checks: [{ point: 'f-1', holds: false, evidence: 'no' }], noticed: [] };
    const redo = await run.submit('verify', missing);
    await run.submit('draft', { draft: body('Both!'), applied: [{ point: 'f-1', at: 'Work' }] });
    const { digest } = applied.tasks?.[0]?.input ?? {};
    const late = await run.submit('verify', { ...missing, digest });
    const spent = await run.submit('verify', missing);
    const undone = await run.accept(spent);
    const deferred = await run.submit('accept', {
      verdict: 'change',
      decisions: [{ point: 'f-1', outcome: 'deferred', reason: 'Next year.' }],
    });
    await run.submit('draft', { draft, applied: [{ point: 'f-1', at: 'Work' }] });
    const gone = { checks: [{ point: 'f-1', holds: true, evidence: 'gone' }], noticed: [] };
    const taken = await run.submit('verify', gone);
    const done = await run.accept(taken);

    expect(asked.tasks).toMatchObject([{ task: 'accept', input: { needsYou: [{ id: 'f-1' }] } }]);
    expect(early.refused?.reason).toBe('these points are not resolved and done: f-1');
    expect(both.refused?.reason).toContain('takes no decisions or feedback');
    expect(decided.tasks).toMatchObject([{ task: 'draft' }]);
    expect(applied.tasks).toMatchObject([{ task: 'verify' }]);
    expect(redo.tasks).toMatchObject([{ task: 'draft' }]);
    expect(spent.tasks).toMatchObject([{ task: 'accept', input: { needsYou: [{ id: 'f-1' }] } }]);
    expect(late.refused?.reason).toContain(`the reply is of ${String(digest)}; `);
    expect(undone.refused?.reason).toBe('these points are not resolved and done: f-1');
    expect(deferred.tasks).toMatchObject([
      { task: 'draft', input: { changes: [{ id: 'f-1', resolution: { undo: true } }] } },
    ]);
    expect(taken.tasks).toMatchObject([{ task: 'accept', input: { needsYou: [] } }]);
    expect(run.filedText(done)).toContain('- Resolution: deferred (owner: Next year.)');
  });

  test('quick-plan takes out a change the owner overrules, and is accepted only once it is seen gone', async () => {
    const run = await planning();
    await stressed(run, { Milk: 5 });
    const claim = { applied: [{ point: 'f-1', at: 'Work' }] };
    const check = (holds: boolean) => ({
      checks: [{ point: 'f-1', holds, evidence: 'the last line' }],
      noticed: [],
    });
    await run.submit('draft', { draft: body('No milk.'), ...claim });
    await run.submit('verify', check(true));
    const overruled = await run.submit('accept', {
      verdict: 'change',
      decisions: [{ point: 'f-1', outcome: 'dismissed', reason: 'Milk is fine.' }],
    });
    const reopened = await run.submit('draft', {
      draft: body('No milk.'),
      cannot: [{ point: 'f-1', why: 'It clashes.' }],
    });
    const unresolved = await run.accept(reopened);
    const insisted = await run.submit('accept', {
      verdict: 'change',
      decisions: [{ point: 'f-1', outcome: 'dismissed', reason: 'Milk is fine.' }],
    });
    const redrafted = await run.submit('draft', { draft, ...claim });
    const redo = await run.submit('verify', check(false));
    await run.submit('draft', { draft, ...claim });
    const spent = await run.submit('verify', check(false));
    const early = await run.accept(spent);
    await run.submit('accept', { verdict: 'change', feedback: 'Take it out.' });
    await run.submit('draft', { draft, ...claim });
    const done = await run.accept(await run.submit('verify', check(true)));

    expect(overruled.tasks).toMatchObject([
      { task: 'draft', input: { changes: [{ id: 'f-1', resolution: { undo: true } }] } },
    ]);
    expect(reopened.tasks).toMatchObject([
      { task: 'accept', input: { needsYou: [{ id: 'f-1', reopened: 'It clashes.' }] } },
    ]);
    expect(unresolved.refused?.reason).toBe('these points are not resolved and done: f-1');
    expect(insisted.tasks).toMatchObject([
      { task: 'draft', input: { changes: [{ id: 'f-1', resolution: { undo: true } }] } },
    ]);
    expect(redrafted.tasks).toMatchObject([{ task: 'verify', input: { known: ['Milk'] } }]);
    expect(redo.tasks).toMatchObject([{ task: 'draft' }]);
    expect(spent.tasks).toMatchObject([{ task: 'accept', input: { needsYou: [{ id: 'f-1' }] } }]);
    expect(early.refused?.reason).toBe('these points are not resolved and done: f-1');
    expect(run.filedText(done)).not.toContain('No milk.');
    expect(run.filedText(done)).toContain('- Resolution: dismissed (owner: Milk is fine.)');
  });

  test('quick-plan gives the owner a change that cannot be made and what a verifier notices, and checks a later draft again', async () => {
    const run = await planning();
    await stressed(run, { Milk: 5, Cups: 5 });
    await run.submit('draft', {
      draft: body('Cups.'),
      applied: [{ point: 'f-2', at: 'Work' }],
      cannot: [{ point: 'f-1', why: 'It clashes.' }],
    });
    const seen = await run.submit('verify', {
      checks: [{ point: 'f-2', holds: true, evidence: 'the last line' }],
      noticed: [candidate('Clash')],
    });
    const sentBack = await run.submit('accept', {
      verdict: 'change',
      feedback: 'Shorter.',
      decisions: [
        { point: 'f-1', outcome: 'dismissed', reason: 'Wrong.' },
        { point: 'f-3', outcome: 'chosen', option: 'b', reason: 'Fine.' },
      ],
    });
    const redrafted = await run.submit('draft', { draft: body('A cup.') });

    expect(seen.tasks).toMatchObject([
      {
        task: 'accept',
        input: { needsYou: [{ id: 'f-3' }, { id: 'f-1', reopened: 'It clashes.' }] },
      },
    ]);
    expect(sentBack.tasks).toMatchObject([{ task: 'draft', input: { feedback: 'Shorter.' } }]);
    expect(redrafted.tasks).toMatchObject([{ task: 'verify', input: { points: [{ id: 'f-2' }] } }]);
  });

  test('quick-plan files nothing once abandoned, leaves every point to the owner when asked, and refuses an unknown setting', async () => {
    const run = await planning({ inputs: ['resolve=owner'] });
    const asked = await stressed(run, { Milk: 5 });
    const abandoned = await run.submit('accept', { verdict: 'abandon' });
    const odd = await planning({ inputs: ['stress=maybe'] });

    expect(asked.tasks).toMatchObject([{ task: 'accept', input: { needsYou: [{ id: 'f-1' }] } }]);
    expect(abandoned.status).toBe('done');
    expect(existsSync(run.plans)).toBe(false);
    expect(JSON.stringify(odd.started)).toContain('the input stress is maybe');
  });

  test('quick-plan refuses a draft that names a path of this host', async () => {
    const run = await planning({ inputs: ['stress=off'] });
    const path = join(run.state, 'tea.md');
    const refused = await run.submit('draft', { draft: body(`See ${path}.`) });

    expect(refused.refused?.reason).toContain(`the reply names ${run.state}; name a file by`);
    expect(refused.tasks).toMatchObject([{ task: 'draft' }]);
  });

  test('quick-plan whose stress test finds nothing goes to the owner', async () => {
    const run = await planning();
    await run.submit('draft', { draft });
    await run.submit('find', { run: 1, candidates: [] });
    const resent = await run.submit('find', { run: 1, candidates: [] });
    const asked = await run.submit('find', { run: 2, candidates: [] });
    const done = await run.accept(asked);

    expect(resent.refused?.reason).toBe('the reply answers run 1; this is run 2');
    expect(resent.tasks).toMatchObject([{ task: 'find', input: { run: 2 } }]);

    expect(asked.tasks).toMatchObject([{ task: 'accept', input: { needsYou: [], resolved: [] } }]);
    expect(run.filedText(done)).toEndWith('## Stress test\n\nNo points.\n');
  });

  /** Finds `titles` with `impact` through a `plan-stress-test` run. */
  async function stressTested(impacts: Record<string, number>, ...inputs: string[]) {
    const run = await planning({
      workflow: 'plan-stress-test',
      inputs: ['subject=Sell tea', ...inputs],
    });
    const found = run.started;
    await run.submit('find', { run: 1, candidates: Object.keys(impacts).map(candidate) });
    await run.submit('merge', { duplicates: [] });
    await run.submit('find', { run: 2, candidates: [] });
    const scored = await run.submit('score', {
      scores: Object.values(impacts).map((impact, index) =>
        score(`f-${String(index + 1)}`, impact),
      ),
    });
    return { ...run, found, scored };
  }

  test('plan-stress-test ranks what it finds with options and a recommendation, and files nothing', async () => {
    const { found, scored, records } = await stressTested({ Crumb: 2, Milk: 8 });

    expect(found.tasks).toMatchObject([
      { task: 'find', performer: 'agent', input: { subject: 'Sell tea', run: 1 } },
    ]);
    expect(scored.status).toBe('done');
    const report = scored.outputs?.report ?? '';
    expect(report.indexOf('### f-2 Milk')).toBe(0);
    expect(report).toContain('- Option a: Do a. Then a. (recommended, confidence 0.90)');
    expect(report).toContain('- Resolution: open');
    expect(existsSync(join(records, 'nav'))).toBe(false);
  });

  test('plan-stress-test resolves each point and saves them when asked', async () => {
    const run = await stressTested(
      { Crumb: 2, Milk: 8, Cups: 9 },
      'resolve=mixed',
      'save=on',
      'title=Stress test of tea',
      'topics=shop',
      'summary=What the tea plan leaves open.',
    );
    const unknown = await run.submit('resolve', {
      decisions: [{ point: 'f-9', outcome: 'dismissed', reason: 'No.' }],
    });
    const half = await run.submit('resolve', {
      decisions: [{ point: 'f-3', outcome: 'chosen', option: 'a', reason: 'Cups first.' }],
    });
    const done = await run.submit('resolve', {
      decisions: [{ point: 'f-2', outcome: 'deferred', reason: 'Next year.' }],
    });

    expect(run.scored.tasks).toMatchObject([
      { task: 'resolve', performer: 'person', input: { needsYou: [{ id: 'f-3' }, { id: 'f-2' }] } },
    ]);
    expect(unknown.refused?.reason).toBe('there is no point f-9');
    expect(half.tasks).toMatchObject([{ task: 'resolve', input: { needsYou: [{ id: 'f-2' }] } }]);
    expect(done.status).toBe('done');
    const text = run.filedText(done);
    expect(text).toContain('## Subject\n\n> Sell tea');
    expect(text).toContain('- Resolution: chosen: Do a. (owner: Cups first.)');
    expect(text).toContain('- Resolution: deferred (owner: Next year.)');
    expect(text).toContain('- Resolution: noted (rule: ');
  });

  test('plan-stress-test saves a subject that is a path as its path in its repository, and no other', async () => {
    const save = ['save=on', 'title=Test of tea', 'topics=shop', 'summary=What it leaves open.'];
    const subjectOf = (named: (parent: string) => string) =>
      planning({
        workflow: 'plan-stress-test',
        inputs: (parent) => [`subject=${named(parent)}`, ...save],
      });
    const subject = 'records: tea.md';
    const run = await subjectOf((parent) => join(parent, 'shop-records/tea.md'));
    expect(run.started.tasks).toMatchObject([{ task: 'find', input: { subject } }]);
    await run.submit('find', { run: 1, candidates: [] });
    const done = await run.submit('find', { run: 2, candidates: [] });
    const outside = await subjectOf((parent) => join(parent, 'tea.md'));

    expect(run.filedText(done)).toContain(`## Subject\n\n> ${subject}\n`);
    expect(outside.started.status).toBe('failed');
    expect(JSON.stringify(outside.started)).toContain('in neither the code repository nor');
  });

  test('plan-stress-test refuses an unknown setting and a save without what the record needs', async () => {
    for (const [inputs, problem] of [
      [['resolve=all'], 'the input resolve is all'],
      [['save=on'], 'the input title is missing'],
    ] as const) {
      const run = await planning({
        workflow: 'plan-stress-test',
        inputs: ['subject=Sell tea', ...inputs],
      });
      expect(JSON.stringify(run.started)).toContain(problem);
    }
  });

  test('a repository declares its own workflows in puni-workflows, listed and run beside those puni ships', async () => {
    const root = makeStateRepository(scratchDirectories);
    writeRepositoryFile(
      root,
      'puni-workflows/hello.ts',
      [
        "import { Annotation, END, START, StateGraph, puniChannels, runTask } from '@puni-01/puni/workflow';",
        "const State = Annotation.Root({ ...puniChannels, greeting: Annotation<string>({ reducer: (_, next) => next, default: () => '' }) });",
        'export default {',
        "  name: 'hello',",
        "  description: 'Say hello.',",
        "  inputs: { who: { description: 'Whom.' } },",
        '  build: () =>',
        '    new StateGraph(State)',
        "      .addNode(...runTask('greet', { run: (state) => Promise.resolve({ greeting: `hello ${state.puniInputs.who}` }) }))",
        "      .addEdge(START, 'greet')",
        "      .addEdge('greet', END),",
        '};',
        '',
      ].join('\n'),
    );

    const checked = await puni.run(['burokrat', 'check'], root);
    const listed = await puni.run(['workflow', 'list'], root);
    const run = await puni.run(
      ['workflow', 'run', 'hello', '--state', '../hello.sqlite', '--input', 'who=Ada'],
      root,
    );

    const status = await puni.run(['workflow', 'status', '--state', '../hello.sqlite'], root);
    const described = await puni.run(['workflow', 'describe', 'hello'], root);

    expect(`${checked.stdout}${checked.stderr}`).not.toContain('workflows.valid');
    expect(listed.stdout).toContain('hello: Say hello.\n');
    expect(listed.stdout).toContain('init-repo: ');
    expect([run.code, JSON.parse(run.stdout)]).toEqual([
      0,
      { runId: expect.any(String) as unknown, status: 'done', outputs: { greeting: 'hello Ada' } },
    ]);
    expect([status.code, JSON.parse(status.stdout)]).toMatchObject([
      0,
      {
        runId: (JSON.parse(run.stdout) as { runId: string }).runId,
        tasks: [{ task: 'greet', reading: 'done', attempts: [{ outcome: 'succeeded' }] }],
      },
    ]);
    expect([described.code, JSON.parse(described.stdout)]).toMatchObject([
      0,
      { name: 'hello', tasks: [{ id: 'greet', kind: 'run' }], steps: [] },
    ]);
  });

  test('a workflow file of the repository that is not a valid workflow is refused by name', async () => {
    const root = makeStateRepository(scratchDirectories);
    writeRepositoryFile(
      root,
      'puni-workflows/raw.ts',
      [
        "import { Annotation, START, StateGraph, puniChannels } from '@puni-01/puni/workflow';",
        'const State = Annotation.Root({ ...puniChannels });',
        "export default { name: 'raw', description: 'Raw.', inputs: {}, build: () => new StateGraph(State).addNode('raw', () => ({})).addEdge(START, 'raw') };",
        '',
      ].join('\n'),
    );

    expect(await puni.run(['workflow', 'list'], root)).toMatchObject({
      code: 2,
      stdout: '',
      stderr:
        'error: puni-workflows/raw.ts workflow raw: the node raw was not made by runTask, agentTask or subgraphTask\n',
    });
  });
});
