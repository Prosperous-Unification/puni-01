import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acceptedForm2Digest, judgeForm2 } from '@puni-monorepo/shared-plan';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';
import { buildPairTemplate, openPair, plain } from './governed-pair.test-host';

const scratchDirectories = removeScratchDirectoriesAfterEach();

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
  "pr checks") echo '[{"name":"gate","bucket":"pass"}]' ;;
  "pr merge")
    base=$(cat "$st/base")
    git fetch -q origin "refs/heads/$base"; tip=$(git rev-parse FETCH_HEAD)
    git fetch -q origin "refs/heads/$3"; head=$(git rev-parse FETCH_HEAD)
    merge=$(git commit-tree "$head^{tree}" -p "$tip" -p "$head" -m "Merge pull request of $3")
    git push -q --no-verify origin "$merge:refs/heads/$base"
    echo "$merge" > "$st/merged" ;;
  "pr list")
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

describe('[p10] puni workflow run build', () => {
  test('builds a valid plan of form 2', () => {
    const held = JSON.parse(JSON.stringify(planDocument())) as Parameters<typeof judgeForm2>[0];
    expect(judgeForm2(held, Infinity)).toEqual([]);
  });

  test('builds a confirmed plan through the run profile, files its report and completes the plan', async () => {
    const template = buildPairTemplate(scratchDirectories, 11, {
      state: {
        'package.json': JSON.stringify({ name: 'demo', scripts: { gate: 'true' } }),
        'apps/one/src/a.ts': 'export const a = 0;\n',
      },
      records: { [confirmed]: planRecord() },
    });
    const host = openPair(
      scratchDirectories,
      template,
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
      /no final review of ([0-9a-f]{40}) by code-quality@1 is filed/u.exec(
        JSON.stringify(blocked),
      ) ?? [];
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
    const answered = await host.next();
    expect(answered).toMatchObject({ status: 'done' });
    const report = (answered.outputs?.['filed'] ?? '') as string;
    expect(report).toStartWith('bur/assessments/040-completed/');
    expect(existsSync(join(host.records, completed))).toBe(true);
    const held = readFileSync(join(host.records, report), 'utf8');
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
    host.useState('again.sqlite');
    const again = await host.start({ plan: completed, journal }, '--profile', 'asking');
    expect(again).toMatchObject({ status: 'done', outputs: { filed: report } });
  }, 60_000);

  test('stops at the claim, naming why, when the records cannot be pushed', async () => {
    const template = buildPairTemplate(scratchDirectories, 11, {
      state: {
        'package.json': JSON.stringify({ name: 'demo', scripts: { gate: 'true' } }),
        'apps/one/src/a.ts': 'export const a = 0;\n',
      },
      records: { [confirmed]: planRecord() },
    });
    const host = openPair(
      scratchDirectories,
      template,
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
