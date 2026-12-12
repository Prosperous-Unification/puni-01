import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { isRecord } from '@puni-monorepo/shared-checkout';
import { readRecordBody, readRecordPoints } from '@puni-monorepo/shared-records';
import {
  removeScratchDirectoriesAfterEach,
  runGit,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import {
  callerIsAPerson,
  type PuniTestInProcessCli,
  openInProcessPuni,
} from './in-process.test-host';
import { plain } from './governed-pair.test-host';
import { makeStateRepository } from './repository.test-host';

callerIsAPerson();
const scratchDirectories = removeScratchDirectoriesAfterEach();

let puni: PuniTestInProcessCli;
let root: string;
let records: string;
let state: string;

beforeAll(() => {
  puni = openInProcessPuni();
});
afterAll(async () => {
  await puni.close();
});
beforeEach(() => {
  root = makeStateRepository(scratchDirectories);
  runGit(root, ['add', '-A']);
  runGit(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'state']);
  records = join(dirname(root), 'demo-records');
  state = join(dirname(root), 'review.json');
  mkdirSync(records);
  writeFileSync(
    join(records, 'AGENTS.md'),
    '---\npuni-doc-type: agents\n---\n\n# records\n\nIdeas lie in `ideas/`.\n',
  );
  symlinkSync('AGENTS.md', join(records, 'CLAUDE.md'));
  runGit(records, ['init', '-q', '-b', 'trunk']);
});

function input(name: string, value: unknown): string {
  const path = join(dirname(root), name);
  writeFileSync(path, JSON.stringify(value));
  return path;
}

const candidate = {
  title: 'Explain timeouts',
  criteria: ['clarity'],
  evidence: ['apps/one/src/index.ts:1'],
  improvement: 'State what a timeout means.',
};
const adHoc = {
  subject: 'Agent-facing diagnostics',
  instruction: 'Check command failures.',
  criteria: [{ id: 'clarity', goal: 'Make diagnostics actionable.' }],
};

function start(request: unknown, at = state) {
  return puni.run(
    ['burokrat', 'review', 'start', '--request', input('request.json', request), '--state', at],
    root,
  );
}
function submit(response: unknown, at = state) {
  return puni.run(
    ['burokrat', 'review', 'submit', '--state', at, '--result', input('result.json', response)],
    root,
  );
}
function file(title: string, at = state) {
  return puni.run(
    [
      'burokrat',
      'review',
      'file',
      '--state',
      at,
      '--title',
      title,
      '--topics',
      'review',
      '--summary',
      'Check diagnostics.',
    ],
    root,
  );
}

test('[p20] files the scored union of fresh passes and prints highest impact first', async () => {
  const first = await start(adHoc);
  expect(first.stderr).toBe('');
  const recovered = await puni.run(['burokrat', 'review', 'next', '--state', state], root);
  expect(recovered.code).toBe(0);
  expect(JSON.parse(recovered.stdout)).toEqual(JSON.parse(first.stdout));
  expect((await start(adHoc)).code).toBe(2);
  expect(JSON.parse(first.stdout)).toMatchObject({ kind: 'discover', run: 1, ...adHoc });
  expect(
    JSON.parse((await submit({ kind: 'discover', run: 1, candidates: [candidate] })).stdout),
  ).toMatchObject({ kind: 'compare', pool: [] });
  const second = JSON.parse(
    (await submit({ kind: 'compare', run: 1, duplicates: [] })).stdout,
  ) as Record<string, unknown>;
  expect(second).toEqual({ ...(JSON.parse(first.stdout) as object), run: 2 });
  const higher = {
    ...candidate,
    title: 'Name the failed command',
    improvement: 'Print the failed subcommand.',
  };
  await submit({
    kind: 'discover',
    run: 2,
    candidates: [{ ...candidate, title: 'Timeout messages lack context' }, higher],
  });
  const third = await submit({
    kind: 'compare',
    run: 2,
    duplicates: [{ candidate: 1, of: 'f-1' }],
  });
  expect(JSON.parse(third.stdout)).toMatchObject({ kind: 'discover', run: 3 });
  await submit({ kind: 'discover', run: 3, candidates: [higher] });
  expect(
    JSON.parse(
      (await submit({ kind: 'compare', run: 3, duplicates: [{ candidate: 1, of: 'f-2' }] })).stdout,
    ),
  ).toMatchObject({
    kind: 'score',
    findings: [
      { id: 'f-1', title: candidate.title },
      { id: 'f-2', title: higher.title },
    ],
  });
  const unscored = await file('Diagnostic review');
  expect(unscored.code).toBe(2);
  expect(
    (
      await submit({
        kind: 'score',
        scores: [{ id: 'f-1', impact: 20, rationale: 'Improves infrequent timeouts.' }],
      })
    ).code,
  ).toBe(2);
  expect(
    JSON.parse(
      (
        await submit({
          kind: 'score',
          scores: [
            { id: 'f-1', impact: 20, rationale: 'Improves infrequent timeouts.' },
            { id: 'f-2', impact: 90, rationale: 'Makes common failures actionable.' },
          ],
        })
      ).stdout,
    ),
  ).toMatchObject({ kind: 'complete' });
  const filed = await file('Diagnostic review');
  expect(filed.stderr).toBe('');
  expect(filed.code).toBe(0);
  const [path = '', high, low] = filed.stdout.trimEnd().split('\n');
  expect(path).toMatch(/^bur\/findings\//u);
  expect([high, low]).toEqual(['90% f-2 Name the failed command', '20% f-1 Explain timeouts']);
  const text = readFileSync(join(records, path), 'utf8');
  expect(text).toContain('no-new-findings');
  expect(text).not.toContain('- Run: ');
  expect(text).not.toContain('- Bug proofs:');
  expect(text.indexOf(higher.title)).toBeLessThan(text.indexOf(candidate.title));
  expect((await puni.run(['burokrat', 'check', '--repo', 'system-records'], root)).code).toBe(0);
});

/** Completes the empty review journaled at `at`: two discovery runs that find nothing. */
async function completeEmpty(at = state) {
  await submit({ kind: 'discover', run: 1, candidates: [] }, at);
  await submit({ kind: 'discover', run: 2, candidates: [] }, at);
}

describe('[p20] review filing', () => {
  test('filing one journal again returns its first path and findings, and another journal filed under the same title the same day is refused', async () => {
    await start(adHoc);
    await submit({ kind: 'discover', run: 1, candidates: [candidate] });
    await submit({ kind: 'compare', run: 1, duplicates: [] });
    await submit({ kind: 'discover', run: 2, candidates: [] });
    await submit({
      kind: 'score',
      scores: [{ id: 'f-1', impact: 40, rationale: 'Improves infrequent timeouts.' }],
    });
    const first = await file('Diagnostic review');
    expect([first.code, first.stderr]).toEqual([0, '']);
    expect(first.stdout).toMatch(/^bur\/findings\/[^\n]+\n40% f-1 Explain timeouts\n$/u);
    const again = await file('Diagnostic review');
    expect([again.code, again.stdout, again.stderr]).toEqual([0, first.stdout, '']);

    const other = join(dirname(root), 'other-review.json');
    await start(adHoc, other);
    await completeEmpty(other);
    const collision = await file('Diagnostic review', other);
    expect(collision.code).toBe(2);
    expect(collision.stderr).toContain(first.stdout.split('\n')[0] ?? '');
    const filed = readdirSync(join(records, 'bur', 'findings'), { recursive: true });
    expect(filed.filter((name) => String(name).endsWith('.md'))).toHaveLength(1);
  });
});

test('[p30] an empty first pass gets a fresh confirmation', async () => {
  await start(adHoc);
  expect(
    JSON.parse((await submit({ kind: 'discover', run: 1, candidates: [] })).stdout),
  ).toMatchObject({
    kind: 'discover',
    run: 2,
  });
  expect(
    JSON.parse((await submit({ kind: 'discover', run: 2, candidates: [] })).stdout),
  ).toMatchObject({
    kind: 'complete',
  });
  expect((await file('Empty review')).stdout).toContain('No findings.');
});

test('[p20] lists local criteria maps and copies the chosen template into a record at the run limit', async () => {
  writeRepositoryFile(
    root,
    'puni-assessments/diagnostics/1.json',
    JSON.stringify({ criteria: adHoc.criteria }),
  );
  writeRepositoryFile(
    root,
    'puni-assessments/diagnostics/2.json',
    JSON.stringify({ criteria: [{ id: 'actionable', goal: 'Name the next step.' }] }),
  );
  const listed = await puni.run(['burokrat', 'assess', 'templates', '--json'], root);
  expect(listed.stderr).toBe('');
  expect(JSON.parse(listed.stdout)).toContainEqual({ id: 'diagnostics', version: '1' });
  const begin = await start({
    subject: 'Diagnostics',
    instruction: 'Check errors.',
    template: { id: 'diagnostics', version: '1' },
    maxRuns: 1,
  });
  expect(JSON.parse(begin.stdout)).toMatchObject({ criteria: adHoc.criteria });
  await submit({ kind: 'discover', run: 1, candidates: [candidate] });
  expect(
    JSON.parse((await submit({ kind: 'compare', run: 1, duplicates: [] })).stdout),
  ).toMatchObject({
    kind: 'score',
  });
  expect(
    (
      await submit({
        kind: 'score',
        scores: [{ id: 'f-1', impact: 40, rationale: 'More precise timeout messages.' }],
      })
    ).code,
  ).toBe(0);
  const filed = await file('Diagnostic assessment');
  expect(filed.code).toBe(0);
  const [path = ''] = filed.stdout.split('\n');
  expect(path).toMatch(/^bur\/assessment-reviews\//u);
  const body = readFileSync(join(records, path), 'utf8');
  expect(body).toContain('run-limit');
  expect(body).toContain('Make diagnostics actionable.');
  expect((await puni.run(['burokrat', 'check', '--repo', 'system-records'], root)).code).toBe(0);
});

test('[p30] default allows five discovery runs, then scores even when the last adds a finding', async () => {
  await start(adHoc);
  for (let run = 1; run <= 5; run++) {
    await submit({
      kind: 'discover',
      run,
      candidates: [{ ...candidate, title: `Candidate ${String(run)}` }],
    });
    const next = await submit({ kind: 'compare', run, duplicates: [] });
    expect(JSON.parse(next.stdout)).toMatchObject(
      run === 5 ? { kind: 'score' } : { kind: 'discover', run: run + 1 },
    );
  }
});

test('[p20] a working tree review refuses a changed snapshot rather than mixing evidence', async () => {
  writeRepositoryFile(root, 'local.txt', 'First');
  const first = await start({ ...adHoc, workingTree: true });
  const task = JSON.parse(first.stdout) as { readonly snapshot: string };
  expect(task.snapshot).toMatch(/^[a-f\d]{64}$/u);
  writeRepositoryFile(root, 'local.txt', 'Second');
  const next = await submit({ kind: 'discover', run: 1, candidates: [] });
  expect(next.code).toBe(1);
  expect(next.stderr).toContain('working tree changed');
});

/** The snapshot refs the reviewed repository holds, each with the tree it names. */
function snapshotRefs(): readonly string[] {
  const listed = Bun.spawnSync(
    ['git', 'for-each-ref', '--format=%(refname) %(objectname:short)', 'refs/puni/snapshots/'],
    { cwd: root },
  );
  return listed.stdout.toString().split('\n').filter(Boolean);
}

function treeOf(ref: string): string {
  return Bun.spawnSync(['git', 'rev-parse', `${ref}^{tree}`], { cwd: root })
    .stdout.toString()
    .trim();
}

async function startWorkingTree(at = state) {
  const started = await start({ ...adHoc, workingTree: true }, at);
  expect([started.code, started.stderr]).toEqual([0, '']);
  return JSON.parse(started.stdout) as {
    readonly snapshot: string;
    readonly snapshotRef: string;
    readonly snapshotCommit: string;
  };
}

describe('[p20] review snapshot refs', () => {
  test('a working-tree review keeps its snapshot ref until filed, then releases it', async () => {
    writeRepositoryFile(root, 'local.txt', 'First');
    const { snapshotRef, snapshotCommit } = await startWorkingTree();
    expect(snapshotRef).toMatch(/^refs\/puni\/snapshots\/[0-9a-f-]{36}$/u);
    const kept = [`${snapshotRef} ${snapshotCommit.slice(0, 7)}`];
    expect(snapshotRefs()).toEqual(kept);
    await submit({ kind: 'discover', run: 1, candidates: [] });
    expect(snapshotRefs()).toEqual(kept);
    await submit({ kind: 'discover', run: 2, candidates: [] });
    expect(snapshotRefs()).toEqual(kept);
    const filed = await file('Snapshot review');
    expect([filed.code, filed.stderr]).toEqual([0, '']);
    expect(snapshotRefs()).toEqual([]);
  });

  test("two working-tree reviews of one unchanged tree hold two refs, and filing the first leaves the second's naming the same tree", async () => {
    writeRepositoryFile(root, 'local.txt', 'First');
    const second = join(dirname(root), 'second-review.json');
    const a = await startWorkingTree();
    const b = await startWorkingTree(second);
    expect(b.snapshot).toBe(a.snapshot);
    expect(b.snapshotRef).not.toBe(a.snapshotRef);
    expect(snapshotRefs()).toHaveLength(2);
    expect(treeOf(b.snapshotRef)).toBe(treeOf(a.snapshotRef));
    const tree = treeOf(a.snapshotRef);
    await completeEmpty();
    expect((await file('First snapshot review')).code).toBe(0);
    expect(snapshotRefs()).toEqual([`${b.snapshotRef} ${b.snapshotCommit.slice(0, 7)}`]);
    expect(treeOf(b.snapshotRef)).toBe(tree);
    expect((await submit({ kind: 'discover', run: 1, candidates: [] }, second)).code).toBe(0);
  });

  test("a start refused for an existing state path leaves only the first review's snapshot ref", async () => {
    writeRepositoryFile(root, 'local.txt', 'First');
    const { snapshotRef, snapshotCommit } = await startWorkingTree();
    const again = await start({ ...adHoc, workingTree: true });
    expect(again.code).toBe(2);
    expect(again.stderr).toContain(`${state} already exists`);
    expect(snapshotRefs()).toEqual([`${snapshotRef} ${snapshotCommit.slice(0, 7)}`]);
  });

  test('a start at a state path that holds a filing claim or filed marker is refused naming it and leaves no snapshot ref', async () => {
    writeRepositoryFile(root, 'local.txt', 'First');
    for (const leftover of [`${state}.claim.json`, `${state}.filed.json`]) {
      writeFileSync(leftover, '{}\n');
      const started = await start({ ...adHoc, workingTree: true });
      expect([started.code, started.stderr]).toEqual([
        2,
        `error: ${leftover} already exists for ${state}; use a new state path\n`,
      ]);
      expect(existsSync(state)).toBe(false);
      expect(snapshotRefs()).toEqual([]);
      rmSync(leftover);
    }
  });

  test('a working-tree journal holding a digest and no ref is refused naming the missing ref', async () => {
    writeRepositoryFile(root, 'local.txt', 'First');
    await startWorkingTree();
    const journal = JSON.parse(readFileSync(state, 'utf8')) as {
      input: Record<string, unknown>;
    };
    delete journal.input['snapshotRef'];
    delete journal.input['snapshotCommit'];
    writeFileSync(state, `${JSON.stringify(journal)}\n`);
    const next = await puni.run(['burokrat', 'review', 'next', '--state', state], root);
    expect([next.code, next.stderr]).toEqual([
      2,
      'error: review state holds a snapshot but no snapshotRef; it was started before reviews kept their snapshot under a ref, so start a new review\n',
    ]);
  });
});

test('[p30] a working tree review reads HEAD of its own repository, though a hook set GIT_DIR to another', async () => {
  writeRepositoryFile(root, 'local.txt', 'First');
  const head = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: root }).stdout.toString().trim();
  const hooked = process.env['GIT_DIR'];
  process.env['GIT_DIR'] = join(records, '.git');
  try {
    const started = await start({ ...adHoc, workingTree: true });
    expect([started.code, started.stderr]).toEqual([0, '']);
    expect((JSON.parse(started.stdout) as { readonly commit: string }).commit).toBe(head);
  } finally {
    if (hooked === undefined) delete process.env['GIT_DIR'];
    else process.env['GIT_DIR'] = hooked;
  }
});

test('[p30] working tree verification detects tracked edits hidden by assume-unchanged', async () => {
  writeRepositoryFile(root, 'tracked.txt', 'First');
  runGit(root, ['add', 'tracked.txt']);
  runGit(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'tracked']);
  runGit(root, ['update-index', '--assume-unchanged', 'tracked.txt']);
  expect((await start({ ...adHoc, workingTree: true })).code).toBe(0);
  writeRepositoryFile(root, 'tracked.txt', 'Second');
  const next = await submit({ kind: 'discover', run: 1, candidates: [] });
  expect([next.code, next.stderr]).toEqual([
    1,
    'error: the working tree changed since the review started; start a new review of the current snapshot\n',
  ]);
});

test('[p30] a supplied run cap or working tree setting must have its declared type', async () => {
  expect((await start({ ...adHoc, maxRuns: null })).stderr).toBe(
    'error: maxRuns must be a positive integer\n',
  );
  expect((await start({ ...adHoc, workingTree: null })).stderr).toBe(
    'error: workingTree must be true or false\n',
  );
});

test('[p20] a code review refuses the stress template, which judges a goal or a plan', async () => {
  const { subject, instruction } = adHoc;
  expect((await start({ subject, instruction, template: { id: 'stress' } })).stderr).toBe(
    'error: template stress judges a goal or a plan, not code; run the review workflow with it\n',
  );
});

let runs = 0;

/** A run of `workflow`, with a run file and a journal of its own, whose record inputs are given, and a driver of its tickets. */
async function reviewing(workflow: string, ...inputs: string[]) {
  const remote = join(dirname(root), 'records.git');
  if (!inputs.includes('save=off') && !existsSync(remote)) {
    plain(records, 'config', 'user.name', 't');
    plain(records, 'config', 'user.email', 't@t');
    plain(records, 'add', 'AGENTS.md', 'CLAUDE.md');
    plain(records, 'commit', '-qm', 'records');
    plain(records, 'clone', '-q', '--bare', '.', remote);
    plain(records, 'remote', 'add', 'origin', remote);
  }
  runs += 1;
  const run = join(dirname(root), `run-${String(runs)}.sqlite`);
  const journal = join(dirname(root), `review-${String(runs)}.json`);
  const at = ['--state', run];
  const named = (each: string) => each.slice(0, each.indexOf('='));
  const given = [
    ...[`journal=${journal}`, 'title=Review', 'topics=review', 'summary=Check it.'].filter(
      (each) => !inputs.some((own) => named(own) === named(each)),
    ),
    ...inputs,
  ];
  const read = (answered: { stdout: string }) =>
    JSON.parse(answered.stdout) as {
      status: string;
      refused?: { reason: string };
      tasks?: {
        task: string;
        pause?: string;
        performer: string;
        input: Record<string, unknown>;
        workspace?: string;
      }[];
      outputs?: { filed?: { path: string }; checkSummary?: string; report?: string };
    };
  const started = read(
    await puni.run(
      ['workflow', 'run', workflow, ...at, ...given.flatMap((each) => ['--input', each])],
      root,
    ),
  );
  let last = started;
  const reply = async (task: string, value: unknown) => {
    const pause = last.tasks?.find((ticket) => ticket.task === task)?.pause ?? 'none handed out';
    const given = ['--task', task, '--pause', pause, '--result', input('reply.json', value)];
    last = read(await puni.run(['workflow', 'submit', ...at, ...given], root));
    return last;
  };
  const recordOf = (done: { outputs?: { filed?: { path: string } } }) =>
    plain(remote, 'show', `HEAD:${done.outputs?.filed?.path ?? ''}`);
  return { started, reply, recordOf };
}
const pointOf = (title: string, evidence = 'apps/one/src/index.ts:1') => ({
  kind: 'improvement',
  title,
  criteria: ['clarity'],
  evidence: [evidence],
  options: [
    { id: 'a', text: 'Say it.', consequences: 'Clear.', effect: 'change', reversible: true },
    { id: 'b', text: 'Leave it.', consequences: 'Unclear.', effect: 'none', reversible: true },
  ],
});
const scoreOf = (point: string, impact: number) => ({
  point,
  impact,
  rationale: 'People read it.',
  weights: [
    { option: 'a', weight: 80 },
    { option: 'b', weight: 20 },
  ],
  other: 0,
});

test('[p20] a review finds, merges, ranks and files findings with options and a recommendation', async () => {
  const { started, reply, recordOf } = await reviewing(
    'review',
    `request=${input('request.json', adHoc)}`,
  );
  expect(started.tasks).toMatchObject([
    {
      task: 'find-code',
      input: { run: 1, criteria: adHoc.criteria, subject: { subject: adHoc.subject } },
    },
  ]);
  const homely = await reply('find-code', {
    run: 1,
    candidates: [pointOf('Slow', join(root, 'x.ts:1'))],
  });
  const bare = await reply('find-code', {
    run: 1,
    candidates: [{ ...pointOf('Slow'), kind: 'question', evidence: [] }],
  });
  expect(homely.refused?.reason).toContain(root);
  expect(bare.refused?.reason).toContain('cites no evidence');
  await reply('find-code', { run: 1, candidates: [pointOf('Explain timeouts')] });
  await reply('merge', { duplicates: [] });
  await reply('find-code', {
    run: 2,
    candidates: [pointOf('Timeouts lack words', 'b.ts:2'), pointOf('Name it')],
  });
  await reply('merge', { duplicates: [{ candidate: 1, point: 'f-1' }] });
  await reply('find-code', { run: 3, candidates: [] });
  const short = await reply('score', { scores: [scoreOf('f-1', 20)] });
  expect(short.refused?.reason).toContain('leaves out f-2');
  const done = await reply('score', { scores: [scoreOf('f-1', 20), scoreOf('f-2', 90)] });

  expect(done.status, JSON.stringify(done)).toBe('done');
  expect(done.outputs?.filed?.path).toMatch(/^bur\/findings\//u);
  expect(done.outputs?.checkSummary).toMatch(/^system-records, /u);
  const text = recordOf(done);
  expect(text.indexOf('Name it')).toBeLessThan(text.indexOf('Explain timeouts'));
  expect(text).toContain('- New findings per run: 1, 1, 0');
  expect(text).toContain('- Evidence: b.ts:2');
  expect(text).toContain('Recommended: Say it. Option a: Say it. Clear. Option b: Leave it.');
  expect(text).not.toContain('Resolution:');
});

describe('[p20] filing a code review with a refuted bug', () => {
  test('a code review whose only bug was refuted files through file and reads back', async () => {
    const { started, reply, recordOf } = await reviewing(
      'review',
      `request=${input('request.json', { ...adHoc, maxRuns: 1 })}`,
    );
    const path = 'apps/one/src/timeout.test.ts';
    const content =
      "import { expect, test } from 'bun:test';\ntest('times out', () => { expect(1).toBe(1); });\n";
    const scratch = started.tasks?.[0]?.workspace ?? '';
    writeRepositoryFile(scratch, path, content);
    const bug = {
      ...pointOf('Timeouts never fire'),
      kind: 'bug',
      proof: {
        tests: [{ name: `${path} > times out`, files: [{ path, content }], expect: 'Expected: 2' }],
      },
    };
    await reply('find-code', { run: 1, candidates: [bug] });
    const done = await reply('merge', { duplicates: [] });

    expect(scratch).not.toBe('');
    expect(done.status).toBe('done');
    const text = recordOf(done);
    expect(text).toContain(
      '- New findings per run: 1\n- Run limit: 1\n- Stop: run-limit\n- Bug proofs: 0 proven, 1 refuted, 0 unproven (0%)\n\n## Findings\n\nNo findings.',
    );
    expect(readRecordPoints(readRecordBody(text) ?? '')).toMatchObject({
      kind: 'document',
      document: {
        points: [
          {
            id: 'f-1',
            kind: 'bug',
            proof: { tests: [{ run: { outcome: 'passed' } }] },
            resolution: { outcome: 'noted', effect: 'none', by: 'rule' },
          },
        ],
      },
    });
    const checked = await puni.run(['burokrat', 'check', '--repo', 'system-records'], root);
    expect(checked.stdout).toStartWith('ok: system-records, ');
  });
});

describe('[p20] filing a proving code review', () => {
  test('a proving code review with a proven 60% finding before an unproven 90% one files through file and reads back', async () => {
    const { started, reply, recordOf } = await reviewing(
      'review',
      `request=${input('request.json', { ...adHoc, maxRuns: 1 })}`,
    );
    const scratch = started.tasks?.[0]?.workspace ?? '';
    // Each test fails with Expected: 2; only the first claims that message, so only it proves its bug.
    const bugOf = (name: string, claimed: string) => {
      const path = `apps/one/src/${name}.test.ts`;
      const content = `import { expect, test } from 'bun:test';\ntest('${name}', () => { expect(1).toBe(2); });\n`;
      writeRepositoryFile(scratch, path, content);
      const tests = [{ name: `${path} > ${name}`, files: [{ path, content }], expect: claimed }];
      return { ...pointOf(`The ${name} bug`), kind: 'bug', proof: { tests } };
    };
    const candidates = [bugOf('proven', 'Expected: 2'), bugOf('unproven', 'Expected: 3')];
    await reply('find-code', { run: 1, candidates });
    await reply('merge', { duplicates: [] });
    const done = await reply('score', { scores: [scoreOf('f-1', 60), scoreOf('f-2', 90)] });

    expect(scratch).not.toBe('');
    expect(done.status).toBe('done');
    const text = recordOf(done);
    expect(text).toContain('- Bug proofs: 1 proven, 0 refuted, 1 unproven (50%)\n');
    expect(text).toMatch(
      /### f-1\n[^#]+- Impact: 60%\n[^#]+- Proof: proven: [^#]+### f-2\n[^#]+- Impact: 90%\n[^#]+- Proof: unproven: /u,
    );
    const checked = await puni.run(['burokrat', 'check', '--repo', 'system-records'], root);
    expect(checked.stdout).toStartWith('ok: system-records, ');
  });
});

test('[p20] a review asked to resolve ends with every point resolved, and files how', async () => {
  const { reply, recordOf } = await reviewing(
    'review',
    `request=${input('request.json', adHoc)}`,
    'resolve=mixed',
  );
  await reply('find-code', { run: 1, candidates: [pointOf('Small'), pointOf('Big')] });
  await reply('merge', { duplicates: [] });
  await reply('find-code', { run: 2, candidates: [] });
  const asked = await reply('score', { scores: [scoreOf('f-1', 50), scoreOf('f-2', 90)] });
  const done = await reply('resolve', {
    decisions: [{ point: 'f-2', outcome: 'deferred', reason: 'Next year.' }],
  });

  expect(asked.tasks).toMatchObject([
    { task: 'resolve', performer: 'person', input: { needsYou: [{ id: 'f-2' }] } },
  ]);
  expect(done.status).toBe('done');
  const text = recordOf(done);
  expect(text).toContain('Resolution: deferred by owner: Next year.');
  expect(text).toContain('Resolution: chosen a by rule: ');
  expect(readRecordPoints(readRecordBody(text) ?? '')).toMatchObject({
    kind: 'document',
    document: {
      points: [
        {
          id: 'f-1',
          other: 0,
          resolution: { outcome: 'chosen', option: 'a', by: 'rule' },
        },
        {
          id: 'f-2',
          impact: 90,
          forecast: [
            { option: 'a', chance: 80 },
            { option: 'b', chance: 20 },
          ],
          other: 0,
          resolution: { outcome: 'deferred', by: 'owner', reason: 'Next year.' },
        },
      ],
    },
  });
});

test('[p20] a review record that cannot be filed asks for other values, and loses nothing', async () => {
  const { reply, recordOf } = await reviewing(
    'review',
    `request=${input('request.json', adHoc)}`,
    'topics=a,b,c,d,e,f',
  );
  await reply('find-code', { run: 1, candidates: [pointOf('Small')] });
  await reply('merge', { duplicates: [] });
  await reply('find-code', { run: 2, candidates: [] });
  const asked = await reply('score', { scores: [scoreOf('f-1', 50)] });
  const done = await reply('record', { title: 'Review', topics: 'review', summary: 'Check it.' });

  expect(asked.tasks).toMatchObject([{ task: 'record', performer: 'person' }]);
  expect(asked.tasks?.[0]?.input['reason']).toContain('topics has 6 entries');
  expect(done.status).toBe('done');
  expect(recordOf(done)).toContain('- Title: Small');
});

test('[p20] a review with min-impact and min-confidence notes small and unsure points instead of asking', async () => {
  const unsure = {
    ...scoreOf('f-2', 60),
    weights: [
      { option: 'a', weight: 44 },
      { option: 'b', weight: 22 },
    ],
    other: 34,
  };
  const asked = await reviewing(
    'review',
    `request=${input('request.json', adHoc)}`,
    'resolve=mixed',
  );
  await asked.reply('find-code', { run: 1, candidates: [pointOf('Small'), pointOf('Unsure')] });
  await asked.reply('merge', { duplicates: [] });
  await asked.reply('find-code', { run: 2, candidates: [] });
  const owner = await asked.reply('score', { scores: [scoreOf('f-1', 40), unsure] });
  expect(owner.tasks).toMatchObject([{ task: 'resolve', input: { needsYou: [{ id: 'f-2' }] } }]);

  const lean = await reviewing(
    'review',
    `request=${input('request.json', adHoc)}`,
    'resolve=mixed',
    'min-impact=50',
    'min-confidence=50',
  );
  await lean.reply('find-code', { run: 1, candidates: [pointOf('Small'), pointOf('Unsure')] });
  await lean.reply('merge', { duplicates: [] });
  await lean.reply('find-code', { run: 2, candidates: [] });
  const done = await lean.reply('score', { scores: [scoreOf('f-1', 40), unsure] });
  expect(done.status).toBe('done');
  expect(lean.recordOf(done)).toContain('its impact 40% is below 50%');
  expect(lean.recordOf(done)).toContain('its confidence 44% is below 50%');
});

test('[p30] a stress review with runs=1 scores after one discovery run', async () => {
  const { started, reply } = await reviewing(
    'review',
    'template=stress',
    'subject=Sell tea',
    'runs=1',
  );
  expect(started.tasks).toMatchObject([{ task: 'find', input: { run: 1 } }]);
  await reply('find', {
    run: 1,
    candidates: [{ ...pointOf('Who buys it'), criteria: ['fits-the-facts'] }],
  });
  const merged = await reply('merge', { duplicates: [] });
  expect(merged.tasks).toMatchObject([{ task: 'score' }]);
});

test.each([
  ['min-impact=101', 'the input min-impact is 101'],
  ['min-confidence=0.5', 'the input min-confidence is 0.5'],
  ['runs=0', 'the input runs is 0'],
])('[p30] a review refuses %s', async (given, problem) => {
  const { started } = await reviewing('review', 'template=stress', 'subject=Sell tea', given);
  expect(JSON.stringify(started)).toContain(problem);
});

test('[p30] a review refuses runs beside a request file, which holds maxRuns', async () => {
  const { started } = await reviewing(
    'review',
    `request=${input('request.json', adHoc)}`,
    'runs=2',
  );
  expect(JSON.stringify(started)).toContain('the input runs is in the request file');
});

test('[p30] a review refuses an unknown resolve setting', async () => {
  const { started } = await reviewing(
    'review',
    `request=${input('request.json', adHoc)}`,
    'resolve=all',
  );
  expect(JSON.stringify(started)).toContain('the input resolve is all');
});

test('[p20] a review whose working tree changed files nothing', async () => {
  const { reply } = await reviewing(
    'review',
    `request=${input('request.json', { ...adHoc, workingTree: true })}`,
  );
  await reply('find-code', { run: 1, candidates: [] });
  writeRepositoryFile(root, 'new.txt', 'new\n');
  const answered = await reply('find-code', { run: 2, candidates: [] });

  expect(answered.status).not.toBe('done');
  expect(JSON.stringify(answered)).toContain('the working tree changed since the review started');
});

test('[p30] a review whose working tree changed is refused before the next round is handed out', async () => {
  const { reply } = await reviewing(
    'review',
    `request=${input('request.json', { ...adHoc, workingTree: true })}`,
  );
  writeRepositoryFile(root, 'new.txt', 'new\n');
  const answered = await reply('find-code', { run: 1, candidates: [pointOf('Small')] });

  expect(answered.status).toBe('failed');
  expect(JSON.stringify(answered)).toContain('the working tree changed since the review started');
});

test('[p30] a review with save=off whose working tree changed ends with no points', async () => {
  const { reply } = await reviewing(
    'review',
    `request=${input('request.json', { ...adHoc, workingTree: true })}`,
    'save=off',
  );
  await reply('find-code', { run: 1, candidates: [pointOf('Small')] });
  await reply('merge', { duplicates: [] });
  writeRepositoryFile(root, 'new.txt', 'new\n');
  const answered = await reply('find-code', { run: 2, candidates: [] });

  expect(answered.status).not.toBe('done');
  expect(JSON.stringify(answered)).toContain('the working tree changed since the review started');
});

test('[p20] a review assesses against the bundled code-quality@1 and files a record naming it', async () => {
  const { started, reply, recordOf } = await reviewing(
    'review',
    'template=code-quality@1',
    'subject=The CLI',
    'instruction=Assess the code.',
  );
  expect(started.tasks).toMatchObject([
    { task: 'find-code', input: { subject: { template: { id: 'code-quality', version: '1' } } } },
  ]);
  await reply('find-code', { run: 1, candidates: [] });
  const done = await reply('find-code', { run: 2, candidates: [] });

  expect(done.status).toBe('done');
  expect(recordOf(done)).toContain('code-quality');
  expect(recordOf(done)).toContain('- Template version: 1');
});

test('[p20] the shipped templates and a team template load unchanged, and a team stress template replaces the shipped one', async () => {
  const diagnostics = [{ id: 'actionable', goal: 'Name the next step.' }];
  const teamStress = [{ id: 'is-funded', goal: 'Someone pays for it.' }];
  writeRepositoryFile(
    root,
    'puni-assessments/diagnostics/1.json',
    JSON.stringify({ criteria: diagnostics }),
  );
  writeRepositoryFile(
    root,
    'puni-assessments/stress/2.json',
    JSON.stringify({ criteria: teamStress }),
  );
  const listed = await puni.run(['burokrat', 'assess', 'templates'], root);
  const coded = await reviewing(
    'review',
    'template=diagnostics',
    'subject=The CLI',
    'instruction=Check it.',
  );
  const shipped = await reviewing(
    'review',
    'template=code-quality',
    'subject=The CLI',
    'instruction=Check it.',
  );
  const stressed = await reviewing('review', 'template=stress', 'subject=Sell tea');
  const first = await reviewing('review', 'template=stress@1', 'subject=Sell tea');

  expect(listed.stdout).toBe(
    'code-quality@1\ncode-quality@2\ncode-quality@3\ndiagnostics@1\nstress@1\nstress@2\n',
  );
  expect(coded.started.tasks).toMatchObject([
    { task: 'find-code', input: { criteria: diagnostics } },
  ]);
  expect(shipped.started.tasks?.[0]?.input['criteria']).toMatchObject([
    { id: 'correctness' },
    { id: 'maintainability' },
    { id: 'verification' },
    { id: 'comments' },
    { id: 'naming' },
  ]);
  expect(stressed.started.tasks).toMatchObject([
    { task: 'find', input: { subject: 'Sell tea', criteria: teamStress } },
  ]);
  expect(first.started.tasks?.[0]?.input['criteria']).toContainEqual({
    id: 'fits-the-facts',
    goal: 'Nothing contradicts the code, the docs or the records.',
  });
});

test('[p30] a team stress@1 from before stress was shipped replaces the shipped one, and every template still loads', async () => {
  const teamStress = [{ id: 'is-funded', goal: 'Someone pays for it.' }];
  writeRepositoryFile(
    root,
    'puni-assessments/stress/1.json',
    JSON.stringify({ criteria: teamStress }),
  );
  const listed = await puni.run(['burokrat', 'assess', 'templates'], root);
  const shipped = await reviewing(
    'review',
    'template=code-quality',
    'subject=The CLI',
    'instruction=Check it.',
  );
  const stressed = await reviewing('review', 'template=stress@1', 'subject=Sell tea');

  expect(listed.stdout).toBe('code-quality@1\ncode-quality@2\ncode-quality@3\nstress@1\n');
  expect(shipped.started.tasks).toMatchObject([{ task: 'find-code' }]);
  expect(stressed.started.tasks).toMatchObject([{ task: 'find', input: { criteria: teamStress } }]);
});

test('[p20] a review files its findings with their criteria, fields and confidence, and the record reads back', async () => {
  const { started, reply, recordOf } = await reviewing(
    'review',
    `request=${input('request.json', adHoc)}`,
  );
  await reply('find-code', { run: 1, candidates: [pointOf('Explain timeouts', 'b.ts:2')] });
  await reply('merge', { duplicates: [] });
  await reply('find-code', { run: 2, candidates: [] });
  const done = await reply('score', { scores: [scoreOf('f-1', 60)] });

  expect(started.tasks).toMatchObject([{ task: 'find-code', input: { criteria: adHoc.criteria } }]);
  expect(done.status).toBe('done');
  expect(done.outputs?.filed?.path).toMatch(/^bur\/findings\//u);
  const text = recordOf(done);
  expect(text).toMatch(
    /\n- Run: [^\n]+\n- Workflow: review\n- Definition digest: [0-9a-f]{64}\n- Start commit: [0-9a-f]{40}\n- Started at: [^\n]+\n\n## Criteria/u,
  );
  expect(text).toContain('### clarity\n- Goal: Make diagnostics actionable.');
  expect(text).toContain(
    [
      '### f-1',
      '- Title: Explain timeouts',
      '- Criteria: clarity',
      '- Evidence: b.ts:2',
      '- Improvement: Recommended: Say it. Option a: Say it. Clear. Option b: Leave it. Unclear.',
      '- Impact: 60%',
      '- Confidence: 80%',
      '- Rationale: People read it.',
    ].join('\n'),
  );
  const checked = await puni.run(['burokrat', 'check', '--repo', 'system-records'], root);
  expect(checked.code).toBe(0);
  expect(checked.stdout).toStartWith('ok: system-records, ');
});

test('[p20] a review with save=off files nothing and ends with the ranked points', async () => {
  const { reply } = await reviewing(
    'review',
    `request=${input('request.json', adHoc)}`,
    'save=off',
  );
  await reply('find-code', { run: 1, candidates: [pointOf('Small'), pointOf('Big')] });
  await reply('merge', { duplicates: [] });
  await reply('find-code', { run: 2, candidates: [] });
  const done = await reply('score', { scores: [scoreOf('f-1', 30), scoreOf('f-2', 90)] });

  expect(done.status).toBe('done');
  expect(done.outputs?.filed).toBeUndefined();
  expect(done.outputs?.report?.indexOf('### f-2 Big')).toBe(0);
  expect(done.outputs?.report).toContain('(recommended, confidence 80%)');
  expect(readdirSync(records).toSorted()).toEqual(['.git', 'AGENTS.md', 'CLAUDE.md']);
});

test('[p20] a stress review files a research record whose points carry their confidence', async () => {
  const { reply, recordOf } = await reviewing('review', 'template=stress', 'subject=Sell tea');
  await reply('find', {
    run: 1,
    candidates: [{ ...pointOf('Milk'), criteria: ['fits-the-facts'] }],
  });
  await reply('merge', { duplicates: [] });
  await reply('find', { run: 2, candidates: [] });
  const done = await reply('score', { scores: [scoreOf('f-1', 70)] });

  expect(done.status, JSON.stringify(done)).toBe('done');
  expect(done.outputs?.filed?.path).toMatch(/^nav\/research\//u);
  expect(recordOf(done)).toContain('## Subject\n\n> Sell tea');
  expect(recordOf(done)).toContain('- Option a: Say it. Clear. (recommended, confidence 80%)');
});

test('[p20] stress reads a research record, asks the owner a scored question, and files the answer', async () => {
  const sourceBody = '# Tea service\n\nOpening time is undecided.\n';
  const bodyFile = join(dirname(root), 'research.md');
  writeFileSync(bodyFile, sourceBody);
  const source = await puni.run(
    [
      'navigator',
      'research',
      'add',
      '--title',
      'Tea service',
      '--topics',
      'research',
      '--summary',
      'Opening time is undecided.',
      '--body-file',
      bodyFile,
    ],
    root,
  );
  expect(source.code).toBe(0);
  const record = source.stdout.trim();
  const { started, reply, recordOf } = await reviewing(
    'review',
    'template=stress',
    `subject=records: ${record}`,
    'resolve=owner',
    'runs=1',
  );
  expect(started.tasks).toMatchObject([
    { task: 'find', input: { subject: { record, body: '\n' + sourceBody } } },
  ]);
  await reply('find', {
    run: 1,
    candidates: [
      {
        ...pointOf('When should service begin?'),
        kind: 'question',
        criteria: ['fits-the-facts'],
        options: [],
      },
    ],
  });
  await reply('merge', { duplicates: [] });
  const question = {
    id: 'f-1',
    kind: 'question',
    options: [],
    impact: 75,
    rationale: 'Opening time determines which customers can visit.',
    forecast: [],
    other: 100,
  };
  const asked = await reply('score', {
    scores: [
      {
        point: question.id,
        impact: question.impact,
        rationale: question.rationale,
        weights: [],
        other: question.other,
      },
    ],
  });
  expect(asked.tasks).toMatchObject([
    { task: 'resolve', performer: 'person', input: { needsYou: [question] } },
  ]);
  const verifying = await reply('resolve', {
    decisions: [{ point: question.id, outcome: 'other', text: 'At noon.', reason: 'Demand.' }],
  });
  expect(verifying.tasks).toMatchObject([
    { task: 'verify', performer: 'agent', input: { points: [question] } },
  ]);
  const { digest, subject } = verifying.tasks?.[0]?.input ?? {};
  expect(digest).toBeString();
  const report = isRecord(subject) ? subject['draft'] : undefined;
  if (typeof report !== 'string') throw new Error('the verifier received no research report');
  expect(report).toContain('At noon.');
  const checks = [{ point: question.id, holds: true, evidence: 'The report records noon.' }];
  const stale = await reply('verify', { digest: 'stale', checks, noticed: [] });
  expect(stale.refused?.reason).toContain('the reply is of stale');
  const done = await reply('verify', { digest, checks, noticed: [] });
  expect(done.status).toBe('done');
  const filed = recordOf(done);
  expect(filed).toContain('## Points\n\n' + report + '\n\n');
  expect(readRecordPoints(readRecordBody(filed) ?? '')).toMatchObject({
    kind: 'document',
    document: {
      schema: 'puni.points/1',
      points: [
        {
          ...question,
          resolution: { outcome: 'other', text: 'At noon.', reason: 'Demand.', by: 'owner' },
          verification: { holds: true, evidence: 'The report records noon.' },
        },
      ],
    },
  });
  expect(readFileSync(join(records, record), 'utf8')).toContain(sourceBody);
});

test('[p20] stress files nothing when verification contradicts an owner decision in its report', async () => {
  const { reply } = await reviewing(
    'review',
    'template=stress',
    'subject=Sell tea',
    'resolve=owner',
    'runs=1',
  );
  await reply('find', {
    run: 1,
    candidates: [{ ...pointOf('Explain the cost'), criteria: ['fits-the-facts'] }],
  });
  await reply('merge', { duplicates: [] });
  await reply('score', { scores: [scoreOf('f-1', 90)] });
  const verifying = await reply('resolve', {
    decisions: [{ point: 'f-1', outcome: 'chosen', option: 'a', reason: 'Explain it.' }],
  });
  expect(verifying.tasks).toMatchObject([{ task: 'verify' }]);
  const digest = verifying.tasks?.[0]?.input['digest'];
  const stopped = await reply('verify', {
    digest,
    checks: [{ point: 'f-1', holds: false, evidence: 'The report omits what the owner chose.' }],
    noticed: [],
  });

  expect(stopped.status).toBe('blocked');
  expect(JSON.stringify(stopped)).toContain('f-1');
  expect(JSON.stringify(stopped)).toContain('The report omits what the owner chose.');
  expect(readdirSync(records).toSorted()).toEqual(['.git', 'AGENTS.md', 'CLAUDE.md']);
});

test('[p20] stress files an explicit empty points block when it found nothing to ask', async () => {
  const { reply, recordOf } = await reviewing(
    'review',
    'template=stress',
    'subject=Sell tea',
    'resolve=owner',
    'runs=1',
  );
  const done = await reply('find', { run: 1, candidates: [] });

  expect(done.status).toBe('done');
  expect(readRecordPoints(readRecordBody(recordOf(done)) ?? '')).toEqual({
    kind: 'document',
    document: { schema: 'puni.points/1', points: [] },
  });
});

test('[p30] stress refuses a named records path that is a symlink', async () => {
  const record = 'nav/research/020-confirmed/tea.md';
  const outside = join(dirname(root), 'outside.md');
  writeFileSync(outside, '# Outside\n');
  mkdirSync(join(records, dirname(record)), { recursive: true });
  symlinkSync(outside, join(records, record));
  const { started } = await reviewing('review', 'template=stress', `subject=records: ${record}`);

  expect(started.status).toBe('failed');
  expect(JSON.stringify(started)).toContain(record);
  expect(JSON.stringify(started)).toContain('regular file');
});

test('[p20] a stress review refuses a subject that is code, and a review refuses unclear inputs', async () => {
  const code = await reviewing('review', 'template=stress', `subject=${join(root, 'tea.md')}`);
  expect(code.started.status).toBe('failed');
  expect(JSON.stringify(code.started)).toContain(
    'the stress template is not for code, and the subject is code: tea.md',
  );
  for (const [subject, named] of [
    ['apps/one/src/index.ts', 'apps/one/src/index.ts'],
    ['./apps/one/src/index.ts', 'apps/one/src/index.ts'],
    ['apps/one/src/index.ts  apps/one', 'apps/one/src/index.ts, apps/one'],
    ['54dc59a..f319b32', '54dc59a..f319b32'],
  ] as const) {
    const { started } = await reviewing('review', 'template=stress', `subject=${subject}`);
    expect(JSON.stringify(started)).toContain(`and the subject is code: ${named};`);
  }
  for (const subject of ['Make apps/one/src/index.ts say why', join(dirname(root), 'plan.md')]) {
    const { started } = await reviewing(
      'review',
      'template=stress',
      `subject=${subject}`,
      'save=off',
    );
    expect(started.tasks).toMatchObject([{ task: 'find', input: { subject } }]);
  }
  for (const [inputs, problem] of [
    [['subject=Sell tea'], 'give exactly one of the inputs template and request'],
    [['template=code-quality', 'subject=The CLI'], 'the input instruction is missing'],
    [['template=stress', 'subject=Sell tea', 'save=maybe'], 'the input save is maybe'],
    [['template=stress', 'subject=Sell tea', 'title='], 'the input title is missing'],
  ] as const) {
    const { started } = await reviewing('review', ...inputs);
    expect(JSON.stringify(started)).toContain(problem);
  }
});
