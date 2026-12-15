import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { ok, rejects } from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type PuniPublishOutcome,
  type PuniRecordFileInput,
  referToRecord,
} from '@puni-monorepo/shared-records';
import { PuniServiceCallDefective, PuniServiceCallRefused } from '@puni-monorepo/shared-service';
import {
  removeScratchDirectoriesAfterAll,
  removeScratchDirectoriesAfterEach,
  testEnv,
} from '@puni-monorepo/shared-testing';
import {
  buildCandidateTemplate,
  type PuniTestCandidateHost,
  openCandidates,
  plain,
  plan,
  planA,
  planB,
  planC,
  recordText,
} from './candidate.test-host';
import { readDocument } from './candidate-document';

const shared = removeScratchDirectoriesAfterAll();
const scratch = removeScratchDirectoriesAfterEach();
const filed = 'nav/plans/2031-04-05-new-thing.md';

let template = '';
let host: PuniTestCandidateHost;

beforeAll(() => {
  template = buildCandidateTemplate(shared);
});

beforeEach(() => {
  host = openCandidates(scratch, template);
});

afterEach(async () => {
  await host.close();
});

/** The request of a plan of `run` that supersedes the fixture plans `paths`. */
function planRequest(run: string, paths = [planA, planB]) {
  const refs = paths.map(host.refTo);
  return host.requestOf(plan(run, refs), refs);
}

function expectPublished(outcome: PuniPublishOutcome): void {
  expect(outcome).toMatchObject({ kind: 'published', checkout: 'forwarded', notes: [] });
}

/** The data the remote holds at `path`. */
function dataOf(path: string) {
  return readDocument({ file: { path, kind: 'plan', name: path }, text: host.held(path) });
}

describe('[p10] filing', () => {
  test('a merge of two plans is one commit with every backlink, pushed as it was checked', async () => {
    const start = host.tip();
    const candidate = await host.file(planRequest('run-one'));
    expect(candidate).toMatchObject({
      outcome: 'filed',
      conflicts: [],
      run: 'run-one',
      base: start,
      predecessors: [planA, planB],
    });
    expect(host.tip()).toBe(start);
    expect(plain(host.root, 'rev-parse', 'HEAD')).toBe(start);
    expect(plain(host.root, 'status', '--porcelain')).toBe('');
    expect(await host.check(candidate)).toEqual({ blocks: [], others: [] });
    expectPublished(await host.publish(candidate));

    expect(host.tip()).toBe(candidate.commit);
    expect(plain(host.remote, 'rev-parse', `${candidate.commit}^`)).toBe(start);
    const changed = plain(host.remote, 'diff', '--name-only', start, candidate.commit);
    expect(changed.split('\n')).toEqual([planA, planB, filed]);
    expect(host.held(filed)).toContain(`\nsupersedes: ${planA}, ${planB}\n`);
    for (const path of [planA, planB]) {
      expect(host.held(path)).toContain(`\nsuperseded-by: ${filed}\n`);
    }
    expect(candidate.record.path).toBe(filed);
    expect(dataOf(filed)).toMatchObject({ run: { id: 'run-one' }, outcome: 'accepted' });
    expect(plain(host.root, 'rev-parse', 'HEAD')).toBe(candidate.commit);
    expect(host.worktrees()).toEqual([]);
  });

  test('is made on what the remote has, not on the shared checkout or its commits', async () => {
    plain(host.root, 'commit', '-q', '--allow-empty', '-m', 'local');
    const local = plain(host.root, 'rev-parse', 'HEAD');
    const theirs = host.pushOther({ 'dash/a.txt': 'a' });
    const candidate = await host.file(planRequest('run-one'));
    expect(candidate.base).toBe(theirs);
    await host.publish(candidate);
    expect(plain(host.remote, 'log', '--format=%H').split('\n')).not.toContain(local);
  });

  test('a commit the hooks of the repository refuse is blocked, with what they said', async () => {
    plain(host.root, 'config', 'core.hooksPath', join(host.root, '.git', 'own-hooks'));
    const hooks = join(host.root, '.git', 'own-hooks');
    await Bun.write(join(hooks, 'pre-commit'), '#!/bin/sh\necho not this >&2\nexit 1\n');
    Bun.spawnSync(['chmod', '+x', join(hooks, 'pre-commit')]);
    await rejects(
      host.file(planRequest('run-one')),
      (caught) => caught instanceof PuniServiceCallDefective && caught.message.includes('not this'),
    );
  });

  test('a name another record has gets the first 8 characters of the run id', async () => {
    const theirs = recordText(filed);
    host.pushOther({ [filed]: theirs });
    const request = planRequest('0A1b2c3d-rest');
    const candidate = await host.file(request);
    const path = 'nav/plans/2031-04-05-new-thing-0a1b2c3d.md';
    expect(candidate.record.path).toBe(path);
    await host.publish(candidate);
    expect(host.held(filed)).toBe(theirs);
    expect(host.held(planA)).toContain(`\nsuperseded-by: ${path}\n`);
    const again = await host.file(request);
    expect(again).toMatchObject({ record: candidate.record, predecessors: [planA, planB] });
  });

  test('that name taken too is refused, and other values can repair it', async () => {
    host.pushOther({
      [filed]: recordText(filed),
      'nav/plans/2031-04-05-new-thing-run-one.md': recordText(filed),
    });
    await rejects(
      host.file(planRequest('run-one')),
      (caught) =>
        caught instanceof PuniServiceCallRefused && caught.details.repair === 'record-values',
    );
  });
});

describe('[p20] the files of a mockup', () => {
  const digest = 'c0'.repeat(32);
  const page = `dash/mockups/${digest}/index.html`;
  const style = `dash/mockups/${digest}/screens/a-1_b.v2.css`;
  const files = [
    { path: page, text: '<main>Screen</main>\n' },
    { path: style, text: 'main { color: red; }\n' },
  ];

  test('the files of a filing are committed with its record under their own folders, and one outside dash/mockups or with a segment that is not plain is refused', async () => {
    const start = host.tip();
    const refused = [
      `dash/other/${digest}/index.html`,
      `dash/mockups/${digest.slice(1)}/index.html`,
      `dash/mockups/${digest.toUpperCase()}/index.html`,
      `dash/mockups/${digest}`,
      `dash/mockups/${digest}/`,
      `dash/mockups/${digest}//index.html`,
      `dash/mockups/${digest}/.hidden`,
      `dash/mockups/${digest}/../index.html`,
      `dash/mockups/${digest}/a b.html`,
      `nav/plans/${digest}/index.html`,
    ];
    for (const path of refused) {
      const request = { ...planRequest('run-one'), files: [{ path, text: 'x' }] };
      await rejects(
        host.file(request),
        (caught) =>
          caught instanceof PuniServiceCallRefused &&
          caught.message.includes('no file of a mockup'),
      );
    }
    await rejects(
      host.file({ ...planRequest('run-one'), files: [...files, ...files] }),
      (caught) => caught instanceof PuniServiceCallRefused && caught.message.includes('twice'),
    );
    expect(host.worktrees()).toEqual([]);

    const candidate = await host.file({ ...planRequest('run-one'), files });
    expect(await host.check(candidate)).toEqual({ blocks: [], others: [] });
    expectPublished(await host.publish(candidate));
    expect(plain(host.remote, 'rev-parse', `${candidate.commit}^`)).toBe(start);
    const changed = plain(host.remote, 'diff', '--name-only', start, candidate.commit);
    expect(changed.split('\n')).toEqual([page, style, planA, planB, filed]);
    for (const { path, text } of files) expect(host.held(path)).toBe(text);
  });

  test('a link in the way of one fails, naming it, and writes nothing through it', async () => {
    host.pushOther({ 'dash/a.txt': 'a' });
    symlinkSync('../nav', join(host.other, 'dash', 'mockups'));
    plain(host.other, 'add', '-A');
    plain(host.other, 'commit', '-q', '-m', 'link');
    plain(host.other, 'push', '-q', 'origin', 'HEAD:trunk');
    const start = host.tip();
    await rejects(
      host.file({ ...planRequest('run-one'), files }),
      (caught) =>
        caught instanceof PuniServiceCallDefective &&
        caught.message.includes(`write ${page}: mockups is a symlink there, not a directory`),
    );
    expect(host.tip()).toBe(start);
    expect(existsSync(join(host.root, 'nav', digest))).toBe(false);
  });

  test('a dead plan files none of them', async () => {
    const { schema, revision, run, replaces, reshaped, size, settings, ...scored } = plan(
      'run-one',
      [],
    );
    const { points, confidence, calibration } = scored;
    const abandoned = {
      ...{ schema, revision, run, replaces, reshaped, size, settings, rounds: [], reviews: [] },
      ...{ points, confidence, calibration },
      outcome: 'abandoned',
      reason: 'No longer wanted.',
    } as const;
    const start = host.tip();
    const candidate = await host.file(host.requestOf(abandoned, [], { files }));
    expectPublished(await host.publish(candidate));
    const changed = plain(host.remote, 'diff', '--name-only', start, candidate.commit);
    expect(changed.split('\n')).toEqual([filed]);
  });
});

describe('[p20] a conflict', () => {
  test('two runs claim one predecessor: the second supersedes nothing', async () => {
    const first = await host.file(planRequest('run-one'));
    const request = planRequest('run-two', [planB, planC]);
    const second = await host.file(request);
    expect(second.outcome).toBe('filed');
    expectPublished(await host.publish(first));
    expect(await host.publish(second)).toEqual({ kind: 'moved' });
    expect(host.tip()).toBe(first.commit);

    const again = await host.file(request);
    expect(again).toMatchObject({
      outcome: 'conflict',
      conflicts: [`${planB} is superseded`],
      predecessors: [],
      base: first.commit,
    });
    expectPublished(await host.publish(again));
    const path = 'nav/plans/2031-04-05-new-thing-run-two.md';
    expect(again.record.path).toBe(path);
    expect(host.held(path)).not.toContain('\nsupersedes:');
    expect(dataOf(path)).toMatchObject({
      outcome: 'conflict',
      reason: `${planB} is superseded`,
      plan: { goal: 'Do it.' },
    });
    expect(dataOf(path)).not.toHaveProperty('acceptance');
    expect(host.held(planB)).toContain(`\nsuperseded-by: ${filed}\n`);
    expect(host.held(planC)).toBe(recordText(planC));
  });

  test('a record that never comes into force needs nothing and supersedes nothing', async () => {
    await host.publish(await host.file(planRequest('run-one')));
    const { schema, revision, run, replaces, reshaped, size, settings, ...scored } = plan(
      'run-two',
      [host.refTo(planA)],
    );
    const { points, confidence, calibration } = scored;
    const abandoned = {
      ...{ schema, revision, run, replaces, reshaped, size, settings, rounds: [], reviews: [] },
      ...{ points, confidence, calibration },
      outcome: 'abandoned',
      reason: 'No longer wanted.',
    } as const;
    const candidate = await host.file(host.requestOf(abandoned, [host.refTo(planA)]));
    expect(candidate).toMatchObject({ outcome: 'filed', conflicts: [], predecessors: [] });
  });
});

describe('[p20] a request is refused', () => {
  test.each([
    ['whose predecessors are not those its data names', { predecessors: [] }, 'predecessors'],
    ['whose body hides the data', { body: '```\nopen' }, 'hides the data block'],
    ['whose date is none', { date: '2031-02-30' }, 'date is 2031-02-30'],
  ] as const)('%s', async (_what, changes, reason) => {
    await rejects(
      host.file({ ...planRequest('run-one'), ...changes }),
      (caught) => caught instanceof PuniServiceCallRefused && caught.message.includes(reason),
    );
  });

  test('whose data is not valid, or whose run id is no name', async () => {
    const invalid = { ...plan('run-one', []), size: 'huge' };
    for (const document of [invalid, plan('../x', [])]) {
      await rejects(
        host.file(host.requestOf(document as never)),
        (caught) => caught instanceof PuniServiceCallRefused && /size|run id/u.test(caught.message),
      );
    }
    expect(existsSync(join(host.root, '.git', 'puni'))).toBe(false);
  });

  test('whose run already filed other data', async () => {
    await host.publish(await host.file(host.requestOf(plan('run-one', []))));
    await rejects(
      host.file(host.requestOf({ ...plan('run-one', []), settings: { other: true } })),
      (caught) =>
        caught instanceof PuniServiceCallRefused && caught.message.includes('with other content'),
    );
  });

  test('from another repository than the run started with, and on another default branch', async () => {
    const request = planRequest('run-one');
    const candidate = await host.file(request);
    const elsewhere = { ...host.repository, root: host.other };
    for (const attempt of [
      () => host.file({ ...request, repository: elsewhere }),
      () => host.check({ ...candidate, repository: elsewhere }),
      () => host.publish({ ...candidate, repository: elsewhere }),
    ]) {
      await rejects(
        attempt(),
        (caught) => caught instanceof PuniServiceCallRefused && caught.message.includes(host.other),
      );
    }
    plain(host.remote, 'branch', 'renamed', 'trunk');
    plain(host.remote, 'symbolic-ref', 'HEAD', 'refs/heads/renamed');
    for (const attempt of [() => host.file(request), () => host.publish(candidate)]) {
      await rejects(
        attempt(),
        (caught) =>
          caught instanceof PuniServiceCallDefective && caught.message.includes('now renamed'),
      );
    }
  });
});

describe('[p20] the check', () => {
  test('blocks on what is about the candidate, a directory of it, the whole repository or a cycle', async () => {
    const candidate = await host.file(planRequest('run-one'));
    const finding = (path: string, about?: readonly string[]) => ({
      rule: 'records.fixture',
      path,
      message: 'is wrong',
      remedy: 'correct it',
      ...(about === undefined ? {} : { about }),
    });
    const blocks = [
      finding('.'),
      finding('nav/plans'),
      finding(filed),
      finding(planA),
      finding(planC, [planC, filed]),
    ];
    const others = [
      finding(planC),
      finding('AGENTS.md'),
      finding(planC, [planC, 'nav/plans/2031-04-01-z.md']),
      finding('nav/plan'),
    ];
    host.findings.push(...others, ...blocks);
    expect(await host.check(candidate)).toEqual({ blocks, others });
  });

  test('judges the commit, whatever became of the private worktree', async () => {
    const candidate = await host.file(planRequest('run-one'));
    const [line = ''] = host.worktrees();
    const worktree = line.slice('worktree '.length);
    await Bun.write(join(worktree, filed), 'other');
    plain(worktree, 'checkout', '-q', '--detach', '--force', candidate.base);
    await host.check(candidate);
    expect(plain(worktree, 'rev-parse', 'HEAD')).toBe(candidate.commit);
    rmSync(worktree, { recursive: true });
    await host.check(candidate);
    expect(plain(worktree, 'status', '--porcelain')).toBe('');
    ok(existsSync(join(worktree, filed)));
  });
});

describe('[p30] filing at rules version 7', () => {
  const place = (status: string) => filed.replace('plans/', `plans/${status}/`);
  const pinned = () => {
    const pin = join(host.state, 'puni.json');
    writeFileSync(pin, readFileSync(pin, 'utf8').replace('"rules-version":6', '"rules-version":7'));
  };
  const stamped = (id: string) => ({ ...planRequest(id), at: '2031-04-05T06:07:08.000Z' });

  test('an accepted plan is confirmed, made when the run froze it, and filed once', async () => {
    pinned();
    const labels = { machine: 'box', user: 'ann', harness: 'codex', model: 'm-1', effort: 'high' };
    const env = testEnv(host.state, {
      host: { id: 'test', platform: 'linux', labels },
      run: { runId: 'run-one', workflow: 'plan', startedAt: '2031-04-05T00:00:00Z' },
    });
    const candidate = await host.file(stamped('run-one'), env);
    expect(candidate).toMatchObject({ record: { path: filed }, path: place('020-confirmed') });
    expectPublished(await host.publish(candidate));
    const text = host.held(place('020-confirmed'));
    expect(text).toContain('\nstatus: 020-confirmed\nprev-status: none\n');
    expect(text).toContain('\ncreated-at: 2031-04-05T06:07:08Z\n');
    expect(text).toContain('\ncreated-by: h_box/u_ann/w_plan/h_codex/m_m-1/e_high\n');
    expect(host.held(planA)).toContain(`\nsuperseded-by: ${filed}\n`);
    expect(await host.file(stamped('run-one'))).toMatchObject({ record: candidate.record });
  });

  test('a plan that moved to another status is still the one the run filed, and still current', async () => {
    pinned();
    const candidate = await host.file(stamped('run-one'));
    await host.publish(candidate);
    const moved = host
      .held(place('020-confirmed'))
      .replace(
        'status: 020-confirmed\nprev-status: none',
        'status: 040-completed\nprev-status: 020-confirmed',
      )
      .replace('updated-at: 2031-04-05T06:07:08Z', 'updated-at: 2031-04-09T00:00:00Z');
    plain(host.other, 'pull', '-q', '--ff-only', 'origin', 'trunk');
    plain(host.other, 'rm', '-q', place('020-confirmed'));
    host.pushOther({ [place('040-completed')]: moved });
    expect(await host.file(stamped('run-one'))).toMatchObject({
      record: candidate.record,
      path: place('040-completed'),
    });
    const current = await host.current('plan');
    expect(current.find(({ ref }) => ref.path === filed)).toMatchObject({
      ref: candidate.record,
      path: place('040-completed'),
      date: '2031-04-05',
    });
  });

  test('a plan moved back to draft is neither current nor in force for a filing', async () => {
    pinned();
    await host.publish(await host.file(stamped('run-one')));
    const moved = host
      .held(place('020-confirmed'))
      .replace(
        'status: 020-confirmed\nprev-status: none',
        'status: 010-draft\nprev-status: 020-confirmed',
      );
    plain(host.other, 'pull', '-q', '--ff-only', 'origin', 'trunk');
    plain(host.other, 'rm', '-q', place('020-confirmed'));
    host.pushOther({ [place('010-draft')]: moved });
    const current = await host.current('plan');
    expect(current.find(({ ref }) => ref.path === filed)).toBeUndefined();
    const sources = [referToRecord(filed, moved)];
    const request = host.requestOf(plan('run-two', sources), sources);
    expect((await host.file(request)).conflicts).toEqual([`${filed} is not in force`]);
  });

  test('a plan that ended as a conflict stays a draft', async () => {
    pinned();
    host.pushOther({
      [planA]: recordText(planA, undefined, 'superseded-by: nav/plans/2031-04-02-x.md\n'),
    });
    const candidate = await host.file(stamped('run-one'));
    expect(candidate).toMatchObject({ outcome: 'conflict', path: place('010-draft') });
  });

  test('a retry of a published filing whose title is quoted is the same filing', async () => {
    pinned();
    const request = { ...stamped('run-one'), title: '"Quoted"' };
    const candidate = await host.file(request);
    expectPublished(await host.publish(candidate));
    expect(await host.file(request)).toMatchObject({ record: candidate.record });
  });

  test('a predecessor in a status directory that alone says it is superseded is superseded', async () => {
    pinned();
    const moved = planA.replace('plans/', 'plans/020-confirmed/');
    const text = recordText(planA, undefined, 'superseded-by: nav/plans/2031-04-02-x.md\n');
    plain(host.other, 'pull', '-q', '--ff-only', 'origin', 'trunk');
    plain(host.other, 'rm', '-q', planA);
    host.pushOther({ [moved]: text });
    const candidate = await host.file(stamped('run-one'));
    expect(candidate.conflicts).toContain(`${planA} is superseded`);
  });
});

describe('[p30] a plan that carries out an idea', () => {
  const idea = 'nav/ideas/020-confirmed/2031-04-01-kettle.md';
  const done = 'nav/ideas/040-completed/2031-04-01-kettle.md';
  const place = 'nav/plans/020-confirmed/2031-04-05-new-thing.md';
  const stamp = '2031-04-01T00:00:00Z';
  const by = 'h_test/u_test/w_none/h_none/m_none/e_none';
  const ideaText = [
    '---',
    'puni-doc-type: record',
    'kind: idea',
    'title: Kettle',
    'status: 020-confirmed',
    'prev-status: 010-draft',
    `status-changed-at: ${stamp}`,
    `status-changed-by: ${by}`,
    `created-at: ${stamp}`,
    `created-by: ${by}`,
    `updated-at: ${stamp}`,
    `updated-by: ${by}`,
    'commit: abc1234',
    'topics: fixtures',
    'summary: A fixture.',
    '---',
    '',
    '# Kettle',
    '',
  ].join('\n');
  const pinned = () => {
    const pin = join(host.state, 'puni.json');
    writeFileSync(
      pin,
      readFileSync(pin, 'utf8').replace('"rules-version":6', '"rules-version":14'),
    );
    host.pushOther({ [idea]: ideaText });
  };
  const abandoned = (id: string) => {
    const { schema, revision, run, replaces, reshaped, size, settings, ...scored } = plan(id, []);
    const { points, confidence, calibration } = scored;
    return {
      ...{ schema, revision, run, replaces, reshaped, size, settings, rounds: [], reviews: [] },
      ...{ points, confidence, calibration },
      outcome: 'abandoned',
      reason: 'No longer wanted.',
    } as const;
  };
  const carrying = (run: string, document: PuniRecordFileInput['document'] = plan(run, [])) =>
    host.requestOf(document, [], {
      at: '2031-04-05T06:07:08.000Z',
      completes: [{ path: idea, digest: 'a'.repeat(64) }],
    });

  test('filing it moves the idea to 040-completed in the same commit', async () => {
    pinned();
    const start = host.tip();
    const candidate = await host.file(carrying('run-one'));
    expectPublished(await host.publish(candidate));
    const diff = ['diff', '--no-renames', '--name-only', start, candidate.commit];
    expect(plain(host.remote, ...diff).split('\n')).toEqual([idea, done, place]);
    expect(existsSync(join(host.root, idea))).toBe(false);
    expect(host.held(done)).toContain('\nstatus: 040-completed\nprev-status: 020-confirmed\n');
  });

  test('an abandoned plan leaves the idea where it is', async () => {
    pinned();
    const candidate = await host.file(carrying('run-one', abandoned('run-one')));
    expectPublished(await host.publish(candidate));
    expect(host.held(idea)).toContain('\nstatus: 020-confirmed\n');
  });

  test('a record that is no idea is refused, and nothing is filed', async () => {
    pinned();
    const request = host.requestOf(plan('run-one', []), [], {
      at: '2031-04-05T06:07:08.000Z',
      completes: [host.refTo(planA)],
    });
    await rejects(
      host.file(request),
      (caught) => caught instanceof PuniServiceCallRefused && /is no idea/u.test(caught.message),
    );
  });
});
