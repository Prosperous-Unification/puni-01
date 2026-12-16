import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acceptedForm2Digest, buildDigest, judgeForm2 } from '@puni-monorepo/shared-plan';
import {
  ignoreCallerGitConfig,
  removeScratchDirectoriesAfterEach,
} from '@puni-monorepo/shared-testing';
import { buildPairTemplate, openPair, plain } from './governed-pair.test-host';

const scratchDirectories = removeScratchDirectoriesAfterEach();
ignoreCallerGitConfig();

/**
 * A fake `gh` for a build whose plan may merge: it opens a pull request, says its checks passed,
 * and merges it on the remote of the directory it runs in, with a merge commit, as the forge would.
 * It keeps the base and the merge commit in `$FAKE_GH_STATE`.
 */
const fakeGh = `#!/bin/sh
set -e
st="$FAKE_GH_STATE"
export GIT_AUTHOR_NAME=forge GIT_AUTHOR_EMAIL=forge@example.invalid
export GIT_COMMITTER_NAME=forge GIT_COMMITTER_EMAIL=forge@example.invalid
case "$1 $2" in
  "pr create")
    while [ $# -gt 0 ]; do [ "$1" = --base ] && echo "$2" > "$st/base"; shift; done
    echo "https://forge.example/pull/1" ;;
  "pr view") git ls-remote origin "refs/heads/$3" | cut -f1 ;;
  "pr checks") echo '[{"name":"gate","bucket":"pass"}]' ;;
  "pr merge")
    base=$(cat "$st/base")
    git fetch -q origin "refs/heads/$base"; tip=$(git rev-parse FETCH_HEAD)
    git fetch -q origin "refs/heads/$3"; head=$(git rev-parse FETCH_HEAD)
    merge=$(git commit-tree "$head^{tree}" -p "$tip" -p "$head" -m "Merge pull request of $3")
    git push -q --no-verify origin "$merge:refs/heads/$base"
    echo "$merge" > "$st/merged" ;;
  "pr list")
    case "$*" in *"--state open"*)
      if [ -f "$st/base" ] && [ ! -f "$st/merged" ]; then echo "https://forge.example/pull/1"; fi
      exit 0 ;;
    esac
    if [ -f "$st/merged" ]; then
      printf '[{"state":"MERGED","mergeCommit":{"oid":"%s"}}]\\n' "$(cat "$st/merged")"
    elif [ -f "$st/base" ]; then
      echo '[{"state":"OPEN"}]'
    else
      echo '[]'
    fi ;;
  *) echo "the fake gh has no $1 $2" >&2; exit 1 ;;
esac
`;

let stateHome: string | undefined;
let path: string | undefined;
beforeEach(() => {
  stateHome = process.env['PUNI_STATE_HOME'];
  path = process.env['PATH'];
  process.env['PUNI_STATE_HOME'] = scratchDirectories.createDirectory('puni-build-state-');
  const bin = scratchDirectories.createDirectory('puni-build-gh-');
  writeFileSync(join(bin, 'gh'), fakeGh);
  chmodSync(join(bin, 'gh'), 0o755);
  process.env['FAKE_GH_STATE'] = bin;
  process.env['PATH'] = `${bin}:${path ?? ''}`;
});
afterEach(() => {
  if (stateHome === undefined) delete process.env['PUNI_STATE_HOME'];
  else process.env['PUNI_STATE_HOME'] = stateHome;
  process.env['PATH'] = path;
  delete process.env['FAKE_GH_STATE'];
});

const at = '2026-01-02T10:00:00Z';
const owner = { kind: 'person', id: 'owner' } as const;
const confirmed = 'nav/plans/020-confirmed/2026-01-02-ship-a.md';
const completed = 'nav/plans/040-completed/2026-01-02-ship-a.md';

/** The work of a plan with one leaf, `010`, that adds `a.ts` with its test and README line. */
const work = {
  record: { title: 'Ship a', topics: 'ship', summary: 'Ship a.' },
  goal: 'Ship a.',
  steps: [{ code: 'build', title: 'Build' }],
  dispositions: [],
  estimating: {
    method: 'pert',
    rounding: 'exact',
    depReach: 'whole-item',
    pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
  },
  workItems: [
    {
      ...{ number: '010', name: 'Ship a', type: null, notes: '', evidence: ['shown'] },
      ...{ delivery: 'pr', dependsOn: [], priority: null, traces: [] },
      estimates: [{ step: 'build', optimistic: 1, realistic: 1, pessimistic: 2, confidence: 90 }],
      touches: ['apps/one/src', 'apps/one/README.md'],
      tests: [{ name: 'apps/one/src/a.test.ts', proves: 'a is 1' }],
      docs: ['apps/one/README.md'],
    },
  ],
  scope: { includes: [], leavesOut: [] },
  design: {
    overview: 'A.',
    requirements: [],
    components: [],
    interfaces: [],
    risks: [],
    leftOut: [],
  },
  finalReview: { id: 'code-quality', version: '1' },
  mayMerge: true,
} as const;

/** The data of a plan its owner accepted. */
function planDocument() {
  const digest = acceptedForm2Digest({
    plan: work as never,
    points: [],
    replaces: [],
    reshaped: false,
    size: 'normal',
  });
  const document = {
    ...{ schema: 'puni.plan/7', revision: 1, replaces: [], reshaped: false, size: 'normal' },
    run: {
      id: 'r',
      workflow: 'plan',
      definitionDigest: 'd'.repeat(64),
      startedAt: at,
      endedAt: at,
    },
    settings: {},
    rounds: [
      {
        ...{ id: 'S1', node: 'review', startedAt: at, endedAt: at, actor: owner, host: 'h' },
        ...{ puni: '1', head: 'abcdef0', tree: 'b'.repeat(64), made: { kind: 'handedOut' } },
        refusals: [],
      },
    ],
    reviews: [{ digest, verdict: 'accept', by: owner, at }],
    points: [],
    confidence: 100,
    calibration: { brier: { score: null, of: 0 }, recommended: { hits: 0, of: 0 } },
    outcome: 'accepted',
    acceptance: { kind: 'owner', digest, by: owner },
    plan: work,
  };
  return document;
}

/** The confirmed record of {@link planDocument}. */
function planRecord(): string {
  const by = 'h_host/u_user/w_none/h_claude-code/m_model-1/e_high';
  const fields = {
    'puni-doc-type': 'record',
    kind: 'plan',
    title: 'Ship a',
    status: '020-confirmed',
    'prev-status': 'none',
    ...{ 'status-changed-at': at, 'status-changed-by': by, 'created-at': at, 'created-by': by },
    ...{ 'updated-at': at, 'updated-by': by, commit: 'abc1234', topics: 'ship' },
    summary: 'Ship a.',
  };
  const front = Object.entries(fields).map(([key, value]) => `${key}: ${value}`);
  const json = JSON.stringify(planDocument(), null, 2);
  return ['---', ...front, '---', '', '# Ship a', '', '```json puni-data', json, '```', ''].join(
    '\n',
  );
}

/** The leaf's agent: it sets `a` to 1 in `a.ts`, writes its test and a README line in its worktree, and commits. */
function doLeaf(input: unknown): unknown {
  const { directory } = input as { directory: string };
  mkdirSync(join(directory, 'apps/one/src'), { recursive: true });
  writeFileSync(join(directory, 'apps/one/src/a.ts'), 'export const a = 1;\n');
  writeFileSync(
    join(directory, 'apps/one/src/a.test.ts'),
    "import { expect, test } from 'bun:test';\nimport { a } from './a';\n\ntest('a', () => {\n  expect(a).toBe(1);\n});\n",
  );
  writeFileSync(join(directory, 'apps/one/README.md'), '# one\n\nIt has a.\n');
  plain(directory, 'add', '-A');
  plain(directory, 'commit', '-qm', 'feat: a');
  return { points: [] };
}

function buildTemplate() {
  return buildPairTemplate(scratchDirectories, 11, {
    state: {
      'package.json': JSON.stringify({ name: 'demo', scripts: { gate: 'true' } }),
      'apps/one/src/a.ts': 'export const a = 0;\n',
    },
    records: { [confirmed]: planRecord() },
  });
}

async function startReviewedBuild() {
  const host = openPair(
    scratchDirectories,
    buildTemplate(),
    {
      leaf: [doLeaf],
      'score-leaf': [{ confidence: 90, reason: 'It does what was asked.' }],
      'find-code': [
        {
          run: 1,
          candidates: [
            {
              ...{
                kind: 'improvement',
                title: 'Name the timeout',
                criteria: ['maintainability'],
              },
              evidence: ['apps/one/src/a.ts:1'],
              options: [
                ...[{ id: 'a', text: 'Name it.', consequences: 'Clear.', effect: 'change' }],
                ...[{ id: 'b', text: 'Leave it.', consequences: 'Unclear.', effect: 'none' }],
              ].map((option) => ({ ...option, reversible: true })),
            },
          ],
        },
        { run: 2, candidates: [] },
      ],
      merge: [{ duplicates: [] }],
      score: [
        {
          scores: [
            {
              ...{ point: 'f-1', impact: 30, rationale: 'Readers guess it.', other: 0 },
              weights: [
                { option: 'a', weight: 80 },
                { option: 'b', weight: 20 },
              ],
            },
          ],
        },
      ],
    },
    { check: true, sandboxes: true, workflow: 'build' },
  );
  plain(host.records, 'branch', '--set-upstream-to=origin/trunk', 'trunk');
  const journal = join(host.parent, 'journal');
  const blocked = await host.start({ plan: confirmed, journal }, '--profile', 'asking');
  expect(blocked).toMatchObject({ status: 'blocked', task: 'review' });
  const [, revision = ''] =
    /no final review of ([0-9a-f]{40}) by code-quality@1 is filed/u.exec(JSON.stringify(blocked)) ??
    [];
  const branch = plain(host.state, 'rev-parse', '--abbrev-ref', 'HEAD');
  plain(host.state, 'checkout', '-q', '--detach', revision);
  const reviewed = await host.run([
    ...['workflow', 'run', 'review', '--state', join(host.parent, 'review.sqlite')],
    ...['--profile', 'asking', '--input', 'template=code-quality@1'],
    ...['--input', `subject=${revision}`, '--input', 'instruction=Review the build.'],
    ...['--input', `journal=${join(host.parent, 'review.json')}`],
    ...['--input', 'title=Final review of the build', '--input', 'topics=build,review'],
    ...['--input', 'summary=The final review of the build.'],
  ]);
  plain(host.state, 'checkout', '-q', branch);
  const review = (JSON.parse(reviewed.stdout) as { outputs: { filed: { path: string } } }).outputs
    .filed.path;
  expect(review).toStartWith('bur/assessment-reviews/');
  const filedReview = readFileSync(join(host.records, review), 'utf8');
  expect(filedReview).toContain(`\ncommit: ${revision}\n`);
  expect(filedReview).toMatch(/\n- Workflow: review\n/u);

  return { host, journal, review, revision, filedReview };
}

const unrelated = 'dash/unrelated.json';

async function rejectReportPush(host: ReturnType<typeof openPair>) {
  const hook = join(host.remote, 'hooks', 'pre-receive');
  writeFileSync(hook, '#!/bin/sh\necho refused-build-report-push >&2\nexit 1\n', {
    mode: 0o755,
  });
  mkdirSync(join(host.records, 'dash'), { recursive: true });
  writeFileSync(join(host.records, unrelated), '{}\n');
  plain(host.records, 'add', '--', unrelated);
  const interrupted = await host.next();
  expect(interrupted).toMatchObject({ status: 'blocked', task: 'report' });
  expect(JSON.stringify(interrupted)).toContain('refused-build-report-push');
  const savedCommit = plain(host.records, 'rev-parse', 'HEAD');
  const remote = plain(host.remote, 'ls-tree', '-r', '--name-only', 'trunk');
  expect(remote).not.toContain(completed);
  expect(remote).not.toContain('bur/assessments/040-completed/');
  const savedPath = plain(
    host.records,
    'ls-tree',
    '-r',
    '--name-only',
    savedCommit,
    '--',
    'bur/assessments',
  );

  return { hook, savedCommit, savedPath };
}

/** The title the build report of {@link planDocument} takes. */
const reportTitle = 'Build of 2026-01-02-ship-a';

/**
 * Files an assessment under each title through `dash run log`, as another record that holds the
 * name, and publishes them; returns their paths.
 */
async function occupyReportNames(host: ReturnType<typeof openPair>, titles: readonly string[]) {
  const occupied: string[] = [];
  for (const title of titles) {
    const filed = await host.run([
      ...['dash', 'run', 'log', '--title', title, '--topics', 'build'],
      ...['--summary', 'Another record that holds the name of the build report.'],
    ]);
    expect(filed).toMatchObject({ code: 0, stderr: '' });
    occupied.push(filed.stdout.trim());
  }
  plain(host.records, 'add', '--', ...occupied);
  plain(host.records, 'commit', '-qm', 'Hold the name of the build report', '--', ...occupied);
  plain(host.records, 'push', '-q');
  return occupied;
}

/**
 * Completes the build, then again in a fresh run from the records as they were before its report
 * was filed, and expects both to name one report and the second to publish nothing; returns it.
 */
async function completeTwice(host: ReturnType<typeof openPair>, journal: string, name: string) {
  const before = plain(host.records, 'rev-parse', 'HEAD');
  const delivered = await host.next();
  expect(delivered).toMatchObject({ status: 'done' });
  const published = plain(host.remote, 'rev-parse', 'trunk');
  plain(host.records, 'checkout', '-q', '--detach', before);
  host.useState(name);
  const again = await host.start({ plan: confirmed, journal }, '--profile', 'asking');
  expect(again).toMatchObject({ status: 'done', outputs: { filed: delivered.outputs?.['filed'] } });
  expect(plain(host.remote, 'rev-parse', 'trunk')).toBe(published);
  return delivered.outputs?.['filed'] as string;
}

const planDigest = buildDigest(planDocument() as never);

describe('[p10] puni workflow run build', () => {
  test('builds a valid plan of form 2', () => {
    const held = JSON.parse(JSON.stringify(planDocument())) as Parameters<typeof judgeForm2>[0];
    expect(judgeForm2(held, Infinity)).toEqual([]);
  });

  test('publishes the reviewed build and reuses the remote report on a fresh run', async () => {
    const { host, journal, review, revision, filedReview } = await startReviewedBuild();
    const answered = await host.next();
    expect(answered).toMatchObject({ status: 'done' });
    const report = (answered.outputs?.['filed'] ?? '') as string;
    expect(report).toStartWith('bur/assessments/040-completed/');
    expect(existsSync(join(host.records, completed))).toBe(true);
    const held = host.held(report);

    expect(held).toContain('"tests": [\n        "apps/one/src/a.test.ts"');

    expect(plain(host.records, 'status', '--porcelain')).toBe('');
    expect(host.held(completed)).toContain('status: 040-completed');
    expect(host.recorded(report)).toMatchObject({
      schema: 'puni.assessment/4',
      gate: { revision },
      review: { record: review },
    });
    expect(host.held(report)).toMatch(
      /"run": \{\n {4}"id": "[^"]+",\n {4}"workflow": "build",\n {4}"definitionDigest": "[0-9a-f]{64}",\n {4}"startCommit": "[0-9a-f]{40}"/u,
    );
    const forged = plain(host.state, 'log', '--format=%s', '-1', 'origin/trunk');
    const leafMerge = plain(host.state, 'log', '--format=%s', '-1', 'origin/trunk^2');
    expect(forged).toMatch(/^Merge pull request of puni\/leaves\/\w+\/010$/u);
    expect(leafMerge).toBe('Merge leaf 010');
    expect(host.seen.map(({ task }) => task)).toEqual([
      ...['leaf', 'score-leaf', 'find-code', 'merge', 'find-code', 'score'],
    ]);
    expect(host.seen[0]?.instructions).toContain(
      'a verb for what changes something, the value it returns for what does not, an assertion for a boolean, and a named option rather than a bare true or false',
    );
    const checked = await host.run(['burokrat', 'check', '--repo', 'system-records']);
    expect(checked).toMatchObject({ code: 0, stderr: '' });
    const publishedCommit = plain(host.remote, 'rev-parse', 'trunk');
    unlinkSync(join(host.records, report));
    host.useState('again.sqlite');
    const again = await host.start({ plan: completed, journal }, '--profile', 'asking');
    expect(again).toMatchObject({ status: 'done', outputs: { filed: report } });
    expect(plain(host.remote, 'rev-parse', 'trunk')).toBe(publishedCommit);

    const otherRevision = plain(host.state, 'rev-parse', `${revision}^`);
    host.pushOther({
      [review]: filedReview.replace(`commit: ${revision}`, `commit: ${otherRevision}`),
    });
    host.useState('wrong-review.sqlite');
    const rejected = await host.start({ plan: completed, journal }, '--profile', 'asking');
    expect(rejected).toMatchObject({ status: 'failed', task: 'claim' });
    expect(JSON.stringify(rejected)).toContain(`it reviews ${otherRevision}, not ${revision}`);

    const replacedReview = 'bur/assessment-reviews/020-confirmed/2000-01-01-replaced-review.md';
    const replacedReport = 'bur/assessments/040-completed/2000-01-01-replaced-report.md';
    host.pushOther({
      [review]: filedReview,
      [replacedReview]: filedReview.replace(`commit: ${revision}`, `commit: ${otherRevision}`),
      [replacedReport]: held.replace(review, replacedReview),
    });
    host.useState('with-replaced-report.sqlite');
    const recovered = await host.start({ plan: completed, journal }, '--profile', 'asking');
    expect(recovered).toMatchObject({ status: 'done', outputs: { filed: report } });
  }, 60_000);

  test('finishes using the remote final review while preserving unrelated staged work', async () => {
    const { host, review } = await startReviewedBuild();
    const reviewed = plain(host.records, 'rev-parse', 'HEAD');
    plain(host.records, 'reset', '--keep', `${reviewed}^`);
    expect(existsSync(join(host.records, review))).toBe(false);
    expect(plain(host.remote, 'show', `trunk:${review}`)).toContain('Workflow: review');
    mkdirSync(join(host.records, 'dash'), { recursive: true });
    writeFileSync(join(host.records, unrelated), '{}\n');
    plain(host.records, 'add', '--', unrelated);

    const delivered = await host.next();
    expect(delivered).toMatchObject({ status: 'done' });
    expect(host.recorded(delivered.outputs?.['filed'] as string)).toMatchObject({
      review: { record: review },
    });
    expect(plain(host.records, 'diff', '--cached', '--name-only')).toBe(unrelated);
  }, 60_000);

  test('keeps local edits to an already published final review out of the report commit', async () => {
    const { host, review, filedReview } = await startReviewedBuild();
    writeFileSync(join(host.records, review), `${filedReview}\nUnfinished local note.\n`);
    plain(host.records, 'add', '--', review);

    expect(await host.next()).toMatchObject({ status: 'done' });
    expect(plain(host.remote, 'show', `trunk:${review}`)).not.toContain('Unfinished local note.');
    expect(plain(host.records, 'diff', '--cached', '--name-only')).toBe(review);
  }, 60_000);

  test('resumes a locally refused completion commit in the same build', async () => {
    const { host } = await startReviewedBuild();
    const hooks = join(host.parent, 'report-hooks');
    mkdirSync(hooks);
    plain(host.records, 'config', 'core.hooksPath', hooks);
    const hook = join(hooks, 'pre-commit');
    writeFileSync(hook, '#!/bin/sh\necho refused-report-commit >&2\nexit 1\n', { mode: 0o755 });

    const refused = await host.next();
    expect(refused).toMatchObject({ task: 'report' });
    expect(JSON.stringify(refused)).toContain('refused-report-commit');
    expect(existsSync(join(host.records, completed))).toBe(true);
    expect(plain(host.remote, 'ls-tree', '-r', '--name-only', 'trunk')).not.toContain(completed);

    unlinkSync(hook);
    const delivered = await host.next();
    expect(delivered).toMatchObject({ status: 'done' });
    const remotePaths = plain(host.remote, 'ls-tree', '-r', '--name-only', 'trunk').split('\n');
    expect(remotePaths).toContain(completed);
    const reports = remotePaths.filter((path) => path.startsWith('bur/assessments/040-completed/'));
    expect(reports).toHaveLength(1);
    expect(delivered.outputs?.['filed']).toBe(reports[0]);
  }, 60_000);

  test('reuses the remote report from a stale records checkout', async () => {
    const { host, journal } = await startReviewedBuild();
    const inProgress = plain(host.records, 'rev-parse', 'HEAD');
    const delivered = await host.next();
    expect(delivered).toMatchObject({ status: 'done' });
    const published = plain(host.remote, 'rev-parse', 'trunk');

    plain(host.records, 'checkout', '-q', '--detach', inProgress);
    host.useState('stale-records.sqlite');
    const retried = await host.start({ plan: confirmed, journal }, '--profile', 'asking');
    expect(retried).toMatchObject({
      status: 'done',
      outputs: { filed: delivered.outputs?.['filed'] },
    });
    expect(plain(host.records, 'rev-parse', 'HEAD')).toBe(inProgress);
    expect(plain(host.remote, 'rev-parse', 'trunk')).toBe(published);
  }, 60_000);

  test.each(['same run', 'fresh run'] as const)(
    'retries the rejected report commit in the %s',
    async (route) => {
      const { host, journal } = await startReviewedBuild();
      const { hook, savedPath, savedCommit } = await rejectReportPush(host);
      writeFileSync(join(host.records, savedPath), 'unfinished local edit\n');
      if (route === 'fresh run') {
        plain(host.records, 'commit', '-qm', 'Unrelated work after the report', '--', unrelated);
        host.useState('fresh.sqlite');
        const blocked = await host.start({ plan: completed, journal }, '--profile', 'asking');
        expect(blocked).toMatchObject({ status: 'blocked', task: 'claim' });
        expect(JSON.stringify(blocked)).toContain('refused-build-report-push');
      }
      unlinkSync(hook);
      const recovered = await host.next();
      expect(recovered).toMatchObject({ status: 'done', outputs: { filed: savedPath } });
      expect(plain(host.remote, 'rev-parse', 'trunk')).toBe(savedCommit);
      const published = plain(host.remote, 'ls-tree', '-r', '--name-only', 'trunk').split('\n');
      expect(published.filter((path) => path.startsWith('bur/assessments/'))).toEqual([savedPath]);
      expect(published).toContain(completed);
      expect(published).not.toContain(unrelated);
      expect(readFileSync(join(host.records, savedPath), 'utf8')).toBe('unfinished local edit\n');
      if (route === 'same run')
        expect(plain(host.records, 'diff', '--cached', '--name-only')).toBe(unrelated);
    },
    60_000,
  );

  test("a build whose report name another record already holds files its report with a suffix from its plan's digest", async () => {
    const { host } = await startReviewedBuild();
    const [occupier = ''] = await occupyReportNames(host, [reportTitle]);
    expect(occupier).toMatch(
      /^bur\/assessments\/040-completed\/[\d-]+-build-of-2026-01-02-ship-a\.md$/u,
    );
    const held = host.held(occupier);

    const delivered = await host.next();
    expect(delivered).toMatchObject({
      status: 'done',
      outputs: { filed: occupier.replace(/\.md$/u, `-${planDigest.slice(0, 8)}.md`) },
    });
    expect(host.recorded(delivered.outputs?.['filed'] as string)).toMatchObject({
      plan: { digest: planDigest },
    });
    expect(host.held(occupier)).toBe(held);
    expect(host.held(completed)).toContain('status: 040-completed');
  }, 60_000);

  test('a repeated completion of that build finds its suffixed report', async () => {
    const { host, journal } = await startReviewedBuild();
    const [occupier = ''] = await occupyReportNames(host, [reportTitle]);
    const report = await completeTwice(host, journal, 'again.sqlite');
    expect(report).toBe(occupier.replace(/\.md$/u, `-${planDigest.slice(0, 8)}.md`));
    const remote = plain(host.remote, 'ls-tree', '-r', '--name-only', 'trunk').split('\n');
    expect(remote.filter((path) => path.includes('build-of-2026-01-02-ship-a'))).toEqual(
      [occupier, report].sort(),
    );
  }, 90_000);

  test('a report whose eight-character suffixed name another record holds files under a longer prefix of its plan digest, and a repeated completion finds it', async () => {
    const { host, journal } = await startReviewedBuild();
    const occupied = await occupyReportNames(host, [
      reportTitle,
      `${reportTitle} ${planDigest.slice(0, 8)}`,
    ]);
    const [occupier = ''] = occupied;
    expect(occupied[1]).toBe(occupier.replace(/\.md$/u, `-${planDigest.slice(0, 8)}.md`));
    const report = await completeTwice(host, journal, 'again.sqlite');
    expect(report).toBe(occupier.replace(/\.md$/u, `-${planDigest.slice(0, 12)}.md`));
    const remote = plain(host.remote, 'ls-tree', '-r', '--name-only', 'trunk').split('\n');
    expect(remote.filter((path) => path.includes('build-of-2026-01-02-ship-a'))).toEqual(
      [...occupied, report].sort(),
    );
  }, 90_000);

  test('refuses a saved report commit that includes an unrelated file', async () => {
    const { host, journal } = await startReviewedBuild();
    const { hook } = await rejectReportPush(host);
    unlinkSync(hook);
    plain(host.records, 'commit', '--amend', '--no-edit', '--', unrelated);
    host.useState('mixed.sqlite');
    const rejected = await host.start({ plan: completed, journal }, '--profile', 'asking');
    expect(rejected).toMatchObject({ status: 'failed', task: 'claim' });
    expect(JSON.stringify(rejected)).toContain(`the build report commit also changes ${unrelated}`);
    expect(plain(host.remote, 'ls-tree', '-r', '--name-only', 'trunk')).not.toContain(completed);
  }, 60_000);
  test('stops at the claim, naming why, when the records cannot be pushed', async () => {
    const host = openPair(
      scratchDirectories,
      buildTemplate(),
      {},
      {
        check: true,
        sandboxes: true,
        workflow: 'build',
      },
    );
    const journal = join(host.parent, 'journal');
    const answered = await host.start({ plan: confirmed, journal }, '--profile', 'asking');
    expect(answered).toMatchObject({ status: 'failed', task: 'claim' });
    expect(JSON.stringify(answered)).toContain('has no upstream to push to');
    expect(host.seen).toEqual([]);
  }, 60_000);
});
