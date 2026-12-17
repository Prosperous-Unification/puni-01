import { Database } from 'bun:sqlite';
import { chmodSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { planConfidence } from '@puni-monorepo/shared-points';
import { judgePlanForm2 } from '@puni-monorepo/shared-records';
import { sha256 } from '@puni-monorepo/shared-workflow';
import { expect, test } from 'bun:test';
import { formatRegistry } from '@puni-monorepo/shared-checkout';
import { join } from 'node:path';
import {
  fixtureGitEnv,
  fixtureRemotes,
  removeScratchDirectoriesAfterEach,
  runGit,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';

const scratch = removeScratchDirectoriesAfterEach();
const command = join(import.meta.dir, '../../../../../apps/puni/cli/src/entrypoint.ts');
const afk = 'nav/settings/plan/afk.json';
const legacy = {
  acceptance: 'waived',
  autonomy: { mode: 'delegate', budget: { hours: 8 }, accept: { ownerAt: 70, agentFrom: 70 } },
};

const interactive = 'nav/settings/plan/interactive.json';
const lean = 'nav/settings/plan/lean.json';
const defaultPath = 'nav/settings/plan/default.json';
const buildPaths = ['light', 'standard', 'strict'].map(
  (level) => 'nav/settings/build/' + level + '.json',
);

function createRecordsCheckout() {
  const root = scratch.createDirectory('records-');
  runGit(root, ['init', '-q']);
  runGit(root, ['remote', 'add', 'origin', fixtureRemotes['system-records']]);
  runGit(root, ['config', 'user.name', 'fixture']);
  runGit(root, ['config', 'user.email', 'fixture@example.invalid']);
  writeRepositoryFile(root, 'puni.json', formatRegistry('system-records', fixtureRemotes, 6));
  writeRepositoryFile(root, afk, JSON.stringify(legacy));
  writeRepositoryFile(root, interactive, '{"stress":{"minImpact":30,"ownerAt":70,"agentFrom":70}}');
  writeRepositoryFile(
    root,
    'nav/settings/plan/lean.json',
    '{"stress":{"rounds":1,"minImpact":50,"minConfidence":50}}',
  );
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '-qm', 'fixtures']);
  return { root, temporary: scratch.createDirectory('migration-') };
}

function migrate(
  { root, temporary }: ReturnType<typeof createRecordsCheckout>,
  options: string[] = [],
  env: Record<string, string> = {},
) {
  const invocation = Bun.spawnSync(
    [process.execPath, command, 'navigator', 'settings', 'migrate', ...options],
    {
      cwd: root,
      env: { ...process.env, ...fixtureGitEnv, TMPDIR: temporary, ...env },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  return {
    code: invocation.exitCode,
    stderr: invocation.stderr.toString(),
    stdout: invocation.stdout.toString(),
  };
}

interface Report {
  commit: string;
  digest: string;
  files: { path: string; contents: string | null; projected: string }[];
  changes: string[];
  behavior: {
    plans: { settings: string; size: string; original: unknown; projected: unknown }[];
    defaultPolicy: unknown;
    builds: { settings: string; projected: unknown }[];
  };
}

function report(invocation: ReturnType<typeof migrate>) {
  expect([invocation.code, invocation.stderr]).toEqual([0, '']);
  return JSON.parse(invocation.stdout) as Report;
}

function gitText(root: string, ...args: string[]) {
  const child = Bun.spawnSync(['git', ...args], {
    cwd: root,
    env: { ...process.env, ...fixtureGitEnv },
  });
  expect(child.exitCode).toBe(0);
  return child.stdout.toString().trim();
}

function applyOptions({ commit, digest }: Pick<Report, 'commit' | 'digest'>) {
  return ['--apply', '--commit', commit, '--digest', digest];
}

const acceptedPath = 'nav/plans/2031-04-01-accepted.md';
const waivedPath = 'nav/plans/2031-04-02-waived.md';
const reference = 'nav/references.json';
function fileHistory(root: string) {
  const fixture: unknown = JSON.parse(
    readFileSync(join(import.meta.dir, '../../records/src/filed-data/plan-7.json'), 'utf8'),
  );
  const read = judgePlanForm2(fixture);
  if (
    !('document' in read) ||
    read.document.outcome !== 'accepted' ||
    read.document.acceptance.kind !== 'owner'
  )
    throw new Error('Missing accepted plan fixture');
  const original = read.document;
  // Historical acceptance pins the reviewed bytes independently of today's digest implementation.
  const digest = '3357ddf1778c3a1bc588f0f2309741dfb0ebb6bc7f0ae89775b5346f637de430';
  const accepted = {
    ...original,
    confidence: planConfidence(original.points),
    reviews: original.reviews.map((review) => ({ ...review, digest })),
    acceptance: { ...original.acceptance, digest },
  };
  const commit = gitText(root, 'rev-parse', 'HEAD');
  const pin = { path: afk, commit, digest: sha256(JSON.stringify(legacy)) };
  const waived = {
    ...original,
    confidence: planConfidence(original.points),
    settings: { source: afk, commit, digest: pin.digest, overrides: {}, values: legacy },
    acceptance: { kind: 'waived', settings: pin, irreversible: [] },
  };
  const body = (document: object) =>
    '---\nkind: plan\n---\n\n# Filed plan\n\n```json puni-data\n' +
    JSON.stringify(document, null, 2) +
    '\n```\n';
  writeRepositoryFile(root, acceptedPath, body(accepted));
  writeRepositoryFile(root, waivedPath, body(waived));
  writeRepositoryFile(
    root,
    reference,
    JSON.stringify({ path: acceptedPath, digest: sha256(body(accepted)) }),
  );
  runGit(root, ['add', 'nav']);
  runGit(root, ['commit', '-qm', 'file historical decisions']);
}

function verifyHistoricalApprovals(root: string) {
  const remote = scratch.createDirectory('filed-');
  runGit(root, ['clone', '--bare', '--', root, remote]);
  runGit(remote, ['update-ref', 'refs/heads/filed', gitText(root, 'rev-parse', 'HEAD')]);
  runGit(remote, ['symbolic-ref', 'HEAD', 'refs/heads/filed']);
  runGit(root, ['config', 'remote.origin.url', remote]);
  for (const path of [acceptedPath, waivedPath]) {
    const exported = Bun.spawnSync(
      [process.execPath, command, 'navigator', 'plan', 'export', '--format', 'wbs-plan', path],
      {
        cwd: root,
        env: { ...process.env, ...fixtureGitEnv },
        stderr: 'pipe',
      },
    );
    expect([exported.exitCode, exported.stderr.toString()]).toEqual([0, 'step codes: build\n']);
  }
}

test('[p20] preview checks live preset behavior before applying the candidate', () => {
  const checkout = createRecordsCheckout();
  const { root } = checkout;
  fileHistory(root);
  verifyHistoricalApprovals(root);
  const state = join(root, 'runs.sqlite');
  const db = new Database(state, { create: true });
  db.run('CREATE TABLE runs (id TEXT PRIMARY KEY)');
  db.run("INSERT INTO runs VALUES ('existing')");
  db.close();
  const stateBytes = readFileSync(state);
  const historyBytes = (directory: string) =>
    [acceptedPath, waivedPath, reference].map((path) => readFileSync(join(directory, path)));
  const before = historyBytes(root);
  const preview = report(migrate(checkout));
  expect(preview.commit).toBe(gitText(root, 'rev-parse', 'HEAD'));
  expect(preview.digest).toMatch(/^[a-f0-9]{64}$/u);
  expect(preview.changes).toEqual([afk, interactive, lean, defaultPath, ...buildPaths].sort());
  expect(preview.files.filter(({ contents }) => contents === null).map(({ path }) => path)).toEqual(
    [...buildPaths, defaultPath].sort(),
  );
  expect(preview.files.find(({ path }) => path === afk)?.contents).toBe(JSON.stringify(legacy));
  expect(preview.behavior.plans).toHaveLength(12);
  for (const { settings, size, original, projected } of preview.behavior.plans) {
    expect(projected).toEqual(original);
    expect(projected).toMatchObject({
      owner: {
        finalAcceptance: settings === afk ? 'conditional-waiver' : 'required',
        decidePointsWhenAbsent: settings === afk,
        requireInterviewApproval: false,
      },
      budget: {
        askOwnerAfterCalls: 'unlimited',
        askOwnerAfterHours: settings === afk ? 8 : 'unlimited',
      },
      discretionaryRounds: 'unlimited',
      riskFloor: 'legacy',
      values: {
        stress: {
          rounds: [lean, 'quick'].includes(settings) ? 1 : 2,
          ...(size === 'risky' ? { bySize: { risky: true } } : {}),
        },
      },
    });
  }
  expect(preview.behavior.defaultPolicy).toMatchObject({
    original: { source: 'default', commit: null, values: { acceptance: 'owner' } },
    projected: {
      source: defaultPath,
      strictnessSettings: {
        owner: { finalAcceptance: 'conditional-waiver', decidePointsWhenAbsent: true },
      },
    },
    strict: { finalAcceptance: 'required', decidePointsWhenAbsent: false },
  });
  expect(preview.behavior.builds.map(({ settings }) => settings)).toEqual(buildPaths);
  expect(preview.behavior.builds.map(({ projected }) => projected)).toMatchObject([
    { strictness: 'light', leaves: { runAtOnce: 2 }, finalReview: { maxDiscoveryRounds: 1 } },
    { strictness: 'standard', leaves: { runAtOnce: 4 }, finalReview: { maxDiscoveryRounds: 3 } },
    { strictness: 'strict', leaves: { runAtOnce: 2 }, finalReview: { maxDiscoveryRounds: 5 } },
  ]);
  const applied = migrate(checkout, applyOptions(preview));
  report(applied);
  const { candidate, revision } = JSON.parse(applied.stdout) as {
    candidate: string;
    revision: string;
  };
  expect(gitText(candidate, 'rev-parse', 'HEAD')).toBe(revision);
  expect(preview.behavior.defaultPolicy).toMatchObject({ projected: { commit: revision } });
  expect(gitText(candidate, 'diff', '--name-only', preview.commit, revision).split('\n')).toEqual(
    preview.changes,
  );
  expect(gitText(root, 'rev-parse', 'HEAD')).toBe(preview.commit);
  expect(historyBytes(root)).toEqual(before);
  expect(historyBytes(candidate)).toEqual(before);
  verifyHistoricalApprovals(candidate);
  expect(readFileSync(state)).toEqual(stateBytes);
  const second = report(migrate({ ...checkout, root: candidate }));
  expect(second.changes).toEqual([]);
  const repeated = migrate({ ...checkout, root: candidate }, applyOptions(second));
  expect(report(repeated).changes).toEqual([]);
  expect(JSON.parse(repeated.stdout) as { revision: string }).toMatchObject({ revision });
  // Exercise the built-in default separately from the rollout's intentional authority grant.
  runGit(candidate, ['rm', defaultPath]);
  runGit(candidate, [
    '-c',
    'user.name=test',
    '-c',
    'user.email=test',
    'commit',
    '-qm',
    'exercise built-in fallback',
  ]);
  const fallback = report(migrate({ ...checkout, root: candidate }));
  expect(fallback.behavior.defaultPolicy).toMatchObject({
    original: { source: 'default', commit: null, values: { acceptance: 'owner' } },
  });
}, 20000);

test('[p20] stale commit, digest, source and destination each refuse before opening a candidate', () => {
  const checkout = createRecordsCheckout();
  const preview = report(migrate(checkout));
  function refusal(input: typeof preview, expected: RegExp) {
    // A regular file cannot host a candidate. The stale-input error must come first.
    const refused = migrate(checkout, applyOptions(input), { TMPDIR: join(checkout.root, afk) });
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toMatch(expected);
  }
  refusal({ ...preview, digest: '0'.repeat(64) }, /digest differs.*new preview/iu);
  const changed = JSON.stringify({ ...legacy, together: true });
  writeRepositoryFile(checkout.root, afk, changed);
  refusal(preview, /Changed preset.*afk.*new preview/iu);
  expect(readFileSync(join(checkout.root, afk), 'utf8')).toBe(changed);
  runGit(checkout.root, ['restore', afk]);
  writeRepositoryFile(checkout.root, defaultPath, 'occupied');
  refusal(preview, /occupied.*default.json.*new preview/iu);
  expect(readFileSync(join(checkout.root, defaultPath), 'utf8')).toBe('occupied');
  rmSync(join(checkout.root, defaultPath));
  runGit(checkout.root, ['commit', '--allow-empty', '-qm', 'unrelated']);
  refusal(preview, /commit differs.*new preview/iu);
  expect(report(migrate(checkout)).digest).toBe(preview.digest);
  writeRepositoryFile(checkout.root, defaultPath, '{"schemaVersion":2,"strictness":"strict"}');
  runGit(checkout.root, ['add', defaultPath]);
  runGit(checkout.root, ['commit', '-qm', 'occupied default']);
  expect(migrate(checkout).stderr).toContain('different policy: ' + defaultPath);
}, 20000);

test('[p20] interruption after candidate writes leaves the pin recoverable', () => {
  const checkout = createRecordsCheckout();
  const preview = report(migrate(checkout));
  const bin = scratch.createDirectory('git-interruption-');
  const git = Bun.which('git');
  if (!git) throw new Error('Missing git');
  writeRepositoryFile(
    bin,
    'git',
    '#!' +
      process.execPath +
      '\n' +
      "const args = process.argv.slice(2); if (args.includes('add')) {process.kill(process.ppid,'SIGKILL');process.exit(1)} " +
      'process.exit(Bun.spawnSync([' +
      JSON.stringify(git) +
      ", ...args], {stdout:'inherit',stderr:'inherit'}).exitCode);",
  );
  chmodSync(join(bin, 'git'), 0o755);
  const interrupted = migrate(checkout, applyOptions(preview), {
    PATH: bin + ':' + String(process.env['PATH']),
  });
  expect(interrupted.code).not.toBe(0);
  const remnants = readdirSync(checkout.temporary).filter((name) =>
    name.startsWith('puni-settings-'),
  );
  expect(remnants).toHaveLength(1);
  expect(readFileSync(join(checkout.temporary, remnants[0] ?? '', defaultPath), 'utf8')).toContain(
    'conditional-waiver',
  );
  expect(gitText(checkout.root, 'status', '--porcelain')).toBe('');
  expect(gitText(checkout.root, 'rev-parse', 'HEAD')).toBe(preview.commit);
  const recovered = report(migrate(checkout, applyOptions(preview)));
  expect(recovered.files).toEqual(preview.files);
}, 20000);

test('[p20] prospective resolution refuses a drift in routing and validates every live build file', () => {
  const checkout = createRecordsCheckout();
  writeRepositoryFile(checkout.root, interactive, '{"stress":{"enabled":false}}');
  runGit(checkout.root, ['commit', '-qam', 'unsupported historical routing']);
  expect(migrate(checkout).stderr).toContain('routing differs');
  writeRepositoryFile(
    checkout.root,
    interactive,
    JSON.stringify({ ...legacy, together: true, stress: { bySize: { risky: false } } }),
  );
  writeRepositoryFile(
    checkout.root,
    'nav/settings/build/team.json',
    '{"schemaVersion":2,"leaves":{"runAtOnce":0}}',
  );
  runGit(checkout.root, ['add', 'nav']);
  runGit(checkout.root, ['commit', '-qm', 'include team preset']);
  expect(migrate(checkout).stderr).toContain('leaves.runAtOnce');
  writeRepositoryFile(
    checkout.root,
    'nav/settings/build/team.json',
    '{"schemaVersion":2,"leaves":{"runAtOnce":3}}',
  );
  runGit(checkout.root, ['commit', '-qam', 'valid team preset']);
  const preview = report(migrate(checkout));
  expect(
    preview.behavior.plans.find(
      ({ size, settings }) => size === 'risky' && settings === interactive,
    )?.projected,
  ).toMatchObject({
    owner: { requireInterviewApproval: true },
    values: { stress: { bySize: { risky: false } } },
  });
  expect(preview.behavior.builds.at(-1)?.projected).toMatchObject({ leaves: { runAtOnce: 3 } });
}, 20000);
