import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { strict as assert } from 'node:assert';
import { existsSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isBuildReport, judgePlanForm2, readFiledReview } from '@puni-monorepo/shared-records';
import {
  fixtureGitEnv,
  removeScratchDirectoriesAfterAll,
  removeScratchDirectoriesAfterEach,
} from '@puni-monorepo/shared-testing';
import {
  buildPairTemplate,
  openPair,
  plain,
  publishedOf,
  type PuniTestWorkflowAnswer,
} from './governed-pair.test-host';
import { planPin, smallDraft } from './plan.test-host';

const scratch = removeScratchDirectoriesAfterEach();
const templateScratch = removeScratchDirectoriesAfterAll();
const defaultSettings = 'nav/settings/plan/default.json';
const leafDecision = {
  question: 'How is serving temperature represented?',
  decision: 'Expose an isHot boolean.',
  againstDesign: false,
  touches: ['src/tea.ts'],
};
const grant = {
  repository: 'Prosperous-Unification/puni-01',
  target: 'main',
  scope: 'routine-source-delivery',
  ownerDecisionRef: 'nav/decisions/source-delivery.md#owner-instruction',
};
const target = { repository: grant.repository, branch: grant.target };
const remote = 'https://github.com/' + grant.repository;
const url = remote + '/pull/1';
type Scenario = 'default' | 'red' | 'moving' | 'reserved';
type Pair = ReturnType<typeof openPair>;

// The CLI reads the advertised source URL. Only Git transport operations map it to the local bare repository.
const transport = `#!/bin/sh
set -eu
case " $* " in
  *" fetch "*|*" push "*|*" pull "*|*" ls-remote "*|*" clone "*)
    exec fixture-git -c "url.$PAIR_REMOTE.insteadOf=$PAIR_ORIGIN" "$@" ;;
esac
exec fixture-git "$@"
`;

// This fixture observes the pushed refs. Like the real forge, it creates its own merge commit.
const forge = String.raw`#!/usr/bin/env bun
import { strict as assert } from 'node:assert';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const { PAIR_REMOTE, PAIR_CASE, PAIR_URL } = process.env;
const dir = import.meta.dir;
const file = join(dir, 'pr.json');
const args = process.argv.slice(2);
const field = (key) => (args.includes(key) ? args[args.indexOf(key) + 1] : undefined);
const runGit = (...args) => {
  const answer = Bun.spawnSync(['fixture-git', '--git-dir', PAIR_REMOTE, ...args], {
    env: { ...process.env, GIT_INDEX_FILE: join(dir, 'index') },
  });
  assert.equal(answer.exitCode, 0, answer.stderr.toString());
  return answer.stdout.toString().trim();
};
const branch = field('--head') ?? args[2];
const main = runGit('rev-parse', 'refs/heads/main');
const recordEvent = (name, revision) =>
  appendFileSync(join(dir, 'events'), [name, revision, main].join(' ') + '\n');
// Count every merge request, including one the forge would reject before resolving the PR.
if (args[1] === 'merge') recordEvent('merge', field('--match-head-commit') ?? 'unmatched');
const head = runGit('rev-parse', 'refs/heads/' + branch);
const pr = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
const updatePullRequest = (patch) => writeFileSync(file, JSON.stringify(Object.assign(pr, patch)));
const shouldMoveBase = PAIR_CASE === 'moving';
const reportCheck = (bucket, state, exitCode) => {
  recordEvent(bucket, head);
  console.log(
    JSON.stringify([
      {
        name: 'gate',
        bucket,
        state,
        description: 'Fixture gate',
        link: PAIR_URL + '/checks/' + head,
      },
    ]),
  );
  process.exit(exitCode);
};
assert.equal(args[0], 'pr');
if (args[1] === 'list') {
  if (field('--state') === 'open') {
    if (pr.state === 'OPEN') console.log(PAIR_URL);
  } else console.log(JSON.stringify(pr.state ? [pr] : []));
} else if (args[1] === 'create') {
  assert.equal(field('--base'), 'main');
  assert(!pr.state);
  updatePullRequest({
    url: PAIR_URL,
    number: 1,
    state: 'OPEN',
    headRefName: branch,
    baseRefName: 'main',
    isCrossRepository: false,
  });
  console.log(PAIR_URL);
} else {
  assert.equal(pr.headRefName, branch);
  if (args[1] === 'view') {
    if (field('--jq') === '.commits[-1].oid') {
      if (shouldMoveBase && !pr.stale) {
        updatePullRequest({ stale: true, viewedHead: main });
        recordEvent('stale', head);
        console.log(main);
      } else {
        updatePullRequest({ viewedHead: head });
        console.log(head);
      }
    } else console.log(JSON.stringify({ ...pr, headRefOid: head, baseRefOid: main }));
  } else if (args[1] === 'checks') {
    assert(args.includes('--required'));
    if (pr.viewedHead !== head) {
      recordEvent('checks-for-stale-head', head);
      reportCheck('pass', 'SUCCESS', 0);
    }
    if (PAIR_CASE === 'red') reportCheck('fail', 'FAILURE', 1);
    if (shouldMoveBase && !pr.absent) {
      updatePullRequest({ absent: true });
      recordEvent('absent', head);
      console.error('no required checks reported');
      process.exit(1);
    }
    if (shouldMoveBase && !pr.pending) {
      updatePullRequest({ pending: true });
      reportCheck('pending', 'IN_PROGRESS', 8);
    }
    for (const name of ['tea.ts', 'tea.test.ts']) {
      writeFileSync(join(dir, name), runGit('show', head + ':src/' + name));
    }
    const tests = Bun.spawnSync([process.execPath, 'test', './tea.test.ts'], {
      cwd: dir,
    });
    assert.equal(tests.exitCode, 0, tests.stderr.toString());
    updatePullRequest({ checked: head, base: main });
    if (shouldMoveBase && !pr.advanced) {
      runGit('read-tree', main);
      runGit(
        'update-index',
        '--add',
        '--cacheinfo',
        '100644',
        runGit('rev-parse', main + ':README.md'),
        'other.md',
      );
      const advanced = runGit(
        'commit-tree',
        runGit('write-tree'),
        '-p',
        main,
        '-m',
        'Independent change to main',
      );
      runGit('update-ref', 'refs/heads/main', advanced, main);
      updatePullRequest({ advanced });
    }
    reportCheck('pass', 'SUCCESS', 0);
  } else if (args[1] === 'merge') {
    assert(args.includes('--merge'));
    assert.equal(field('--match-head-commit'), head);
    assert.equal(pr.state, 'OPEN');
    assert.equal(pr.checked, head);
    assert.equal(pr.base, main);
    runGit('merge-base', '--is-ancestor', main, head);
    const oid = runGit(
      'commit-tree',
      head + '^{tree}',
      '-p',
      main,
      '-p',
      head,
      '-m',
      'Merge checked change',
    );
    runGit('update-ref', 'refs/heads/main', oid, main);
    updatePullRequest({
      state: 'MERGED',
      headRefOid: head,
      mergeCommit: { oid },
    });
  } else throw Error('Unexpected forge call ' + args[1]);
}
`;

function proposal() {
  const draft = smallDraft();
  Reflect.deleteProperty(draft, 'mayMerge');
  expect(draft).not.toHaveProperty('mayMerge');
  return {
    ...draft,
    workItems: draft.workItems.map((leaf) => ({
      ...leaf,
      touches: ['src/tea.ts', 'src/tea.test.ts'],
      tests: { list: [{ name: 'src/tea.test.ts > serves hot tea', proves: 'The tea is hot.' }] },
      docs: { list: ['src/tea.ts'] },
    })),
  };
}

function createTemplate() {
  return buildPairTemplate(templateScratch, planPin, {
    state: {
      'src/tea.ts': 'export const isHot = false;\n',
      // Each worktree records the revision on which its own gate actually passed.
      'gate.ts': `import { $ } from 'bun';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
await $\`bun test ./src/tea.test.ts\`;
const receipts = (await $\`git rev-parse --git-common-dir\`.text()).trim();
const revision = await $\`git rev-parse HEAD\`.text();
appendFileSync(join(receipts, process.argv[2]), revision);
`,
      'package.json': JSON.stringify({
        name: 'test-tea',
        scripts: { gate: 'bun gate.ts whole-gate', 'gate:affected': 'bun gate.ts affected-gate' },
      }),
    },
    records: {
      [defaultSettings]:
        JSON.stringify({
          schemaVersion: 2,
          owner: { sourceMergeGrant: grant, finalAcceptance: 'conditional-waiver' },
        }) + '\n',
    },
  });
}

function openDeliveryPair(template: string) {
  const draft = proposal();
  const host = openPair(
    scratch,
    template,
    {
      explore: [{ facts: ['The tea starts cold.'], points: [] }],
      draft: [{ draft }],
      leaf: [
        ({ directory }: { directory: string }) => {
          writeFileSync(
            join(directory, 'src/tea.ts'),
            '/** Whether tea is served hot. */\nexport const isHot = true;\n',
          );
          writeFileSync(
            join(directory, 'src/tea.test.ts'),
            "import { test, expect } from 'bun:test';\nimport { isHot } from './tea';\ntest('serves hot tea', () => expect(isHot).toBeTrue());\n",
          );
          plain(directory, 'add', 'src/tea.ts', 'src/tea.test.ts');
          plain(directory, 'commit', '-qm', 'Serve hot tea');
          return { points: [leafDecision] };
        },
      ],
      'score-leaf': [{ confidence: 90, reason: 'The test exercises hot tea.' }],
      'find-code': [1, 2, 3].map((run) => ({ run, candidates: [] })),
      merge: [{ duplicates: [] }],
      score: [{ scores: [] }],
    },
    { workflow: 'plan', check: true, sandboxes: true },
  );
  const registry = join(host.state, 'puni.json');
  const prior = plain(host.state, 'config', '--get', 'remote.origin.url');
  writeFileSync(
    registry,
    readFileSync(registry, 'utf8').replace(JSON.stringify(prior), JSON.stringify(remote)),
  );
  plain(host.state, 'add', 'puni.json');
  plain(host.state, 'commit', '-qm', 'Select the fixture repository');
  plain(host.state, 'branch', '-m', 'main');
  const repo = join(host.parent, 'state.git');
  plain(host.state, 'config', '--unset-all', 'url.' + repo + '.insteadOf');
  plain(host.state, 'remote', 'set-url', 'origin', remote);
  plain(host.records, 'branch', '--set-upstream-to=origin/trunk', 'trunk');
  return { host, repo, goal: draft.goal };
}

function setEnvironment(settings: Readonly<Record<string, string | undefined>>) {
  const previous = new Map(Object.keys(settings).map((key) => [key, process.env[key]]));
  const set = (key: string, value: string | undefined) => {
    if (value === undefined) Reflect.deleteProperty(process.env, key);
    else process.env[key] = value;
  };
  for (const [key, value] of Object.entries(settings)) set(key, value);
  return () => {
    for (const [key, value] of previous) set(key, value);
  };
}

function installForge(repo: string, scenario: Scenario) {
  const dir = scratch.createDirectory('forge-');
  const git = Bun.which('git');
  assert(git);
  symlinkSync(git, join(dir, 'fixture-git'));
  writeFileSync(join(dir, 'git'), transport, { mode: 0o755 });
  writeFileSync(join(dir, 'gh'), forge, { mode: 0o755 });
  const restore = setEnvironment({
    PATH: dir + ':' + (process.env['PATH'] ?? ''),
    PUNI_STATE_HOME: scratch.createDirectory('state-'),
    PUNI_CONFIG_HOME: scratch.createDirectory('config-'),
    PUNI_ACTOR_KIND: 'agent',
    PAIR_REMOTE: repo,
    PAIR_CASE: scenario,
    PAIR_ORIGIN: remote,
    PAIR_URL: url,
  });
  return {
    pullRequest: (): unknown => JSON.parse(readFileSync(join(dir, 'pr.json'), 'utf8')),
    events: () =>
      readFileSync(join(dir, 'events'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => {
          const [name, head, main] = line.split(' ');
          assert(name && head && main);
          return { name, head, main };
        }),
    restore,
  };
}

const inputs = (fields: Record<string, string>) =>
  Object.entries(fields).flatMap(([k, v]) => ['--input', k + '=' + v]);
const runWorkflow = async (host: Pair, ...args: string[]) => {
  const reply = await host.run(['workflow', ...args]);
  assert.equal(reply.stderr, '');
  return JSON.parse(reply.stdout) as PuniTestWorkflowAnswer;
};
const profiles = ['--profile', 'asking', '--profile-for', 'prove=scoring'];

const runTrailer = (repo: string, commit: string) =>
  plain(repo, 'show', '-s', '--format=%(trailers:key=Puni-Run,valueonly)', commit);

async function runDelivery(template: string, mode: Scenario) {
  const { host, goal, repo } = openDeliveryPair(template);
  const simulation = installForge(repo, mode);
  try {
    plain(host.state, 'push', '-qu', 'origin', 'main');
    plain(repo, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    const base = plain(repo, 'rev-parse', 'main');
    // Once seeded, the source remote accepts pushes only to a leaf PR branch.
    writeFileSync(
      join(repo, 'hooks', 'update'),
      '#!/bin/sh\ncase "$1" in refs/heads/puni/leaves/*) exit 0;; *) exit 1;; esac\n',
      { mode: 0o755, flag: 'wx' },
    );
    const presetCommit = plain(host.remote, 'rev-parse', 'trunk');
    const request =
      mode === 'reserved'
        ? { goal, 'settings-override': JSON.stringify({ owner: { mergeReservation: 'owner' } }) }
        : { goal };
    const planning = await host.start(request, '--profile', 'asking');
    const { path, commit } = publishedOf(planning);
    expect(runTrailer(host.remote, commit)).toBe(planning.runId);
    const judged = judgePlanForm2(host.recorded(path));
    assert('document' in judged);
    const plan = judged.document;
    assert(plan.schema === 'puni.plan/9' && plan.outcome === 'accepted');
    expect(plan.deliveryTarget).toEqual(target);
    expect(plan.settings).toMatchObject({ source: defaultSettings, commit: presetCommit });
    expect(plan.acceptance.kind).toBe('waived');
    expect(plan.mergeDecision).toBeUndefined();
    expect(plan.rounds.some((r) => r.actor.kind === 'person')).toBeFalse();
    expect(plan.plan.mayMerge).toBe(mode !== 'reserved');
    const state = join(host.parent, 'build.sqlite');
    const journal = join(host.parent, 'leaves');
    const build = () =>
      runWorkflow(
        host,
        'run',
        'build',
        '--state',
        state,
        ...inputs({ plan: path, journal }),
        ...profiles,
      );
    const first = mode === 'moving' ? await withFastPolling(build) : await build();
    assert(first.status === 'blocked', JSON.stringify(first));
    const claimedPath = path.replace('/020-confirmed/', '/030-in-progress/');
    expect(claimedPath).not.toBe(path);
    expect(host.recorded(claimedPath)).toEqual(plan);
    expect(runTrailer(host.remote, 'trunk')).toBe(first.runId);
    const model = (task: string) =>
      host.seen.find((round) => round.task === task)?.profile.model.model;
    expect(model('leaf')).toBe('m-ask');
    expect(model('score-leaf')).toBe('m-score');
    const events = simulation.events();
    if (mode === 'red' || mode === 'reserved') {
      expect(first.task).toBe('leaves');
      expect(new Set(events.map((e) => e.name))).toEqual(
        new Set([mode === 'reserved' ? 'pass' : 'fail']),
      );
      expect(plain(repo, 'rev-parse', 'main')).toBe(base);
      expect(plain(host.remote, 'ls-tree', '-r', '--name-only', 'trunk')).not.toContain(
        'bur/assessments/040-completed/',
      );
      if (mode === 'reserved') {
        expect(simulation.pullRequest()).toMatchObject({
          state: 'OPEN',
          checked: events[0]?.head,
          base,
        });
        expect(first.reason).toContain(url + ' waits for the owner');
        expect(first.outputs?.['handoff']).toBeUndefined();
        expect(JSON.parse(readFileSync(join(journal, 'leaves.json'), 'utf8'))).toMatchObject({
          '010': { state: 'pending', delivery: url },
        });
      } else expect(readFileSync(join(journal, 'leaves.json'), 'utf8')).toContain('Fixture gate');
      return;
    }
    expect(first.task).toBe('review');
    const merged = plain(repo, 'rev-parse', 'main');
    const last = events.at(-1);
    assert(last);
    expect(last.name).toBe('merge');
    expect(simulation.pullRequest()).toMatchObject({
      state: 'MERGED',
      checked: last.head,
      mergeCommit: { oid: merged },
    });
    expect(events.at(-2)).toEqual({ ...last, name: 'pass' });
    expect(plain(repo, 'show', '-s', '--format=%P', merged)).toBe(last.main + ' ' + last.head);
    if (mode === 'moving') {
      expect(events.map((e) => e.name)).toEqual([
        'stale',
        'absent',
        'pending',
        'pass',
        'pass',
        'merge',
      ]);
      expect(events.at(-3)?.head).not.toBe(last.head);
      expect(
        readFileSync(join(host.state, '.git', 'affected-gate'), 'utf8')
          .trim()
          .split('\n'),
      ).toContain(last.head);
      expect(plain(repo, 'rev-parse', last.main + '^')).toBe(base);
      expect(plain(repo, 'rev-parse', last.head + '^1')).toBe(last.main);
      expect(plain(repo, 'show', merged + ':other.md')).toBe(
        plain(repo, 'show', base + ':README.md'),
      );
      return;
    }
    expect(events.map((e) => e.name)).toEqual(['pass', 'merge']);
    const review = await fileFinalReview(host, merged, first.reason);
    await publishHandoff(host, state, review, repo, merged, last.head);
    expect(host.recorded(claimedPath.replace('/030-in-progress/', '/040-completed/'))).toEqual(
      plan,
    );
    expect(simulation.events()).toEqual(events);
  } finally {
    simulation.restore();
  }
}

// Keep the live order of Git and check queries, shortening only the simulated forge's idle poll.
async function withFastPolling<T>(body: () => Promise<T>) {
  const wait = Bun.sleep;
  const stub = spyOn(Bun, 'sleep').mockImplementation((ms) => wait(ms === 30000 ? 1 : ms));
  try {
    return await body();
  } finally {
    stub.mockRestore();
  }
}

async function fileFinalReview(host: Pair, revision: string, reason: string) {
  const read = (pattern: RegExp) => {
    const value = pattern.exec(reason)?.[1];
    assert(value, reason);
    return value;
  };
  expect(reason).toContain('no final review of ' + revision);
  const settings = read(/--input build-settings=([a-f0-9]{64})/u);
  const request = {
    template: read(/by (code-quality@\d+) is filed/u),
    subject: revision,
    instruction: read(/--input instruction="([^"]+)"/u),
    'build-settings': settings,
    runs: read(/--input runs=(\d+)/u),
    journal: join(host.parent, 'review-' + settings + '.json'),
    title: 'Review serving hot tea',
    topics: 'tea,review',
    summary: 'Review serving hot tea.',
  };
  plain(host.state, 'checkout', '-q', '--detach', revision);
  const reply = await runWorkflow(
    host,
    'run',
    'review',
    '--state',
    join(host.parent, 'review.sqlite'),
    ...profiles,
    ...inputs(request),
  );
  assert(reply.status === 'done', JSON.stringify(reply));
  const filed = reply.outputs['filed'] as { path: string };
  const published = readFiledReview(host.held(filed.path));
  expect(published.commit).toBe(revision);
  expect(published.review.bugProofs).toBeDefined();
  expect(published.review.run?.id).toBe(reply.runId);
  plain(host.state, 'checkout', '-q', 'main');
  return filed.path;
}

async function publishHandoff(
  host: Pair,
  state: string,
  review: string,
  repo: string,
  merged: string,
  head: string,
) {
  const resume = () => runWorkflow(host, 'next', '--state', state);
  const hook = join(host.remote, 'hooks', 'pre-receive');
  assert(!existsSync(hook));
  writeFileSync(hook, '#!/bin/sh\necho "fixture refuses publication" >&2\nexit 1\n', {
    mode: 0o755,
    flag: 'wx',
  });
  const prior = plain(host.remote, 'rev-parse', 'trunk');
  const failure = await resume();
  assert(failure.status === 'blocked', JSON.stringify(failure));
  expect(failure.task).toBe('report');
  expect(failure.reason).toContain('fixture refuses publication');
  expect(plain(host.remote, 'rev-parse', 'trunk')).toBe(prior);
  const pending = plain(host.records, 'rev-parse', 'HEAD');
  expect(pending).not.toBe(prior);
  const path = plain(
    host.records,
    'ls-tree',
    '-r',
    '--name-only',
    pending,
    '--',
    'bur/assessments/040-completed',
  );
  expect(path).toMatch(/^bur\/assessments\/040-completed\/[^\n]+\.md$/u);
  const later = plain(
    repo,
    'commit-tree',
    merged + '^{tree}',
    '-p',
    merged,
    '-m',
    'Later source work',
  );
  plain(repo, 'update-ref', 'refs/heads/main', later, merged);
  renameSync(hook, hook + '.disabled');
  const done = await resume();
  assert(done.status === 'done', JSON.stringify(done));
  expect(done.outputs['filed']).toBe(path);
  const report = host.recorded(path);
  assert(isBuildReport(report) && report.schema === 'puni.assessment/6');
  expect(runTrailer(host.remote, pending)).toBe(done.runId);
  expect(report.run.id).toBe(done.runId);
  expect(report.leaves).toMatchObject([
    { number: '010', scores: [90], tests: ['src/tea.test.ts > serves hot tea'] },
  ]);
  expect(report.gate).toEqual({ passed: true, revision: merged });
  expect(readFileSync(join(host.state, '.git', 'whole-gate'), 'utf8').trim()).toBe(merged);
  expect(report.review.record).toBe(review);
  expect(report.review.revision).toBe(merged);
  expect(report.target).toEqual(target);
  expect(report.authority).toBe(grant.ownerDecisionRef);
  expect(report.decisions.some((decision) => decision.includes(grant.ownerDecisionRef))).toBeTrue();
  expect(report.deliveries).toHaveLength(1);
  const [delivery] = report.deliveries;
  assert(delivery);
  expect(delivery.pull).toBe(url);
  expect(delivery.checkedHead).toBe(head);
  expect(delivery.merged).toBe(merged);
  expect(host.seen.find((round) => round.task === 'score-leaf')?.input).toMatchObject({
    commit: delivery.candidate,
  });
  expect(plain(repo, 'diff', '--name-only', delivery.base, merged)).toBe(
    'src/tea.test.ts\nsrc/tea.ts',
  );
  expect(delivery.checkedHead).not.toBe(delivery.merged);
  expect(plain(repo, 'rev-parse', head + '^2')).toBe(delivery.candidate);
  expect(delivery.checks).toMatchObject([
    { name: 'gate', outcome: 'pass', link: url + '/checks/' + head },
  ]);
  const handoff = done.outputs['handoff'];
  assert(typeof handoff === 'string');
  expect(done.outputs['deliveries']).toEqual(report.deliveries);
  for (const part of [
    url,
    delivery.candidate,
    head,
    merged,
    review,
    grant.ownerDecisionRef,
    leafDecision.decision,
    'gate — pass',
    url + '/checks/' + head,
    'None recorded.',
  ])
    expect(handoff).toContain(part);
  expect(host.held(path)).toContain(handoff);
  const again = await resume();
  assert(again.status === 'done');
  expect(again.outputs).toEqual(done.outputs);
  expect(plain(host.remote, 'rev-parse', 'trunk')).toBe(pending);
  expect(plain(repo, 'rev-parse', 'main')).toBe(later);
}

describe.serial('[p10] routine source delivery', () => {
  let template: string;
  let restore: () => void;
  beforeAll(() => {
    restore = setEnvironment({
      ...fixtureGitEnv,
      GIT_ALLOW_PROTOCOL: 'file',
      GIT_TEMPLATE_DIR: undefined,
      GIT_AUTHOR_DATE: undefined,
      GIT_COMMITTER_DATE: undefined,
      GIT_AUTHOR_NAME: 'fixture',
      GIT_COMMITTER_NAME: 'fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    });
    template = createTemplate();
  });
  afterAll(() => {
    restore();
  });
  test('Default plan to owner handoff', () => runDelivery(template, 'default'), 30_000);
  test('Protected merge refusal', async () => {
    await runDelivery(template, 'red');
    await runDelivery(template, 'moving');
  }, 30_000);
  test('Reserved delivery from a filed plan', () => runDelivery(template, 'reserved'), 30_000);
});
