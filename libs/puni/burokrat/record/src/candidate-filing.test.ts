import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { ok, rejects } from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type PuniRecordRef, referToRecord } from '@puni-monorepo/shared-records';
import { PuniServiceCallDefective, PuniServiceCallRefused } from '@puni-monorepo/shared-service';
import {
  removeScratchDirectoriesAfterAll,
  removeScratchDirectoriesAfterEach,
  testEnv,
} from '@puni-monorepo/shared-testing';
import {
  buildCandidateTemplate,
  type PuniTestCandidateHost,
  inspected,
  inspection,
  intended,
  intent,
  openCandidates,
  plain,
  plan,
  planA,
  planB,
  planC,
  recordText,
} from './candidate.test-host';
import { readDocument } from './candidate-document';
import type { PuniPublishOutcome } from './contract';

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

/** The request of a plan of `run` that supersedes the fixture plans `paths`, those its intent claims. */
function planRequest(run: string, paths = [planA, planB], from = host.refTo(intended)) {
  const refs = paths.map(host.refTo);
  return host.requestOf(plan(run, from, refs), refs);
}

/** Has the remote hold another intent, which claims the fixture plans `paths`. */
function pushIntent(paths: readonly string[]): PuniRecordRef {
  const path = 'nav/intents/2031-04-04-other.md';
  const text = recordText(
    path,
    intent('other-intent', host.refTo(inspected), paths.map(host.refTo)),
  );
  host.pushOther({ [path]: text });
  return referToRecord(path, text);
}

/** The request of an intent of `run` that claims the fixture plans `paths`. */
function intentRequest(run: string, paths: readonly string[]) {
  return host.requestOf(intent(run, host.refTo(inspected), paths.map(host.refTo)));
}

function expectPublished(outcome: PuniPublishOutcome): void {
  expect(outcome).toMatchObject({ kind: 'published', checkout: 'forwarded', notes: [] });
}

/** The data the remote holds at `path`. */
function dataOf(path: string) {
  const kind = path.startsWith('nav/plans/') ? 'plan' : 'intent';
  return readDocument({ file: { path, kind, name: path }, text: host.held(path) });
}

describe('filing', () => {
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

describe('a conflict', () => {
  test('two runs claim one predecessor: the second supersedes nothing', async () => {
    const from = pushIntent([planB, planC]);
    const first = await host.file(planRequest('run-one'));
    const request = planRequest('run-two', [planB, planC], from);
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

  test.each([
    ['one it does not', [planA, planB, planC], [`${planC} is not claimed by ${intended}`]],
    ['fewer', [planA], [`${planB}, which ${intended} claims, is not superseded`]],
  ] as const)(
    'a plan that supersedes other plans than its intent claims is one: %s',
    async (_what, paths, conflicts) => {
      const candidate = await host.file(planRequest('run-one', [...paths]));
      expect(candidate).toMatchObject({ outcome: 'conflict', conflicts, predecessors: [] });
      await host.publish(candidate);
      expect(host.held(planA)).toBe(recordText(planA));
    },
  );

  test('two runs claim one group: the second intent is one', async () => {
    const first = await host.file(intentRequest('run-one', [planC]));
    const request = intentRequest('run-two', [planC]);
    const second = await host.file(request);
    await host.publish(first);
    expect(await host.publish(second)).toEqual({ kind: 'moved' });
    const again = await host.file(request);
    const claim = `${planC} is claimed by ${first.record.path}`;
    expect(again).toMatchObject({ outcome: 'conflict', conflicts: [claim] });
    await host.publish(again);
    expect(dataOf(again.record.path)).toMatchObject({ outcome: 'conflict', reason: claim });
    expect((await host.file(intentRequest('run-three', [planA]))).conflicts).toEqual([
      `${planA} is claimed by ${intended}`,
    ]);
  });

  test('a second plan of one intent is one, while the first is current', async () => {
    const claimed = await host.file(intentRequest('run-one', []));
    await host.publish(claimed);
    const first = await host.file(planRequest('run-two', [], claimed.record));
    expect(first).toMatchObject({ outcome: 'filed' });
    await host.publish(first);
    expect((await host.file(planRequest('run-three', [], claimed.record))).conflicts).toEqual([
      `${claimed.record.path} is already planned by ${first.record.path}`,
    ]);
  });

  test('a claim ends with the intent that made it', async () => {
    const request = intentRequest('run-one', [planA, planB]);
    const candidate = await host.file({ ...request, predecessors: [host.refTo(intended)] });
    expect(candidate).toMatchObject({ outcome: 'filed', predecessors: [intended] });
    await host.publish(candidate);
    expect(host.held(intended)).toContain(`\nsuperseded-by: ${candidate.record.path}\n`);
    const conflict = await host.file(intentRequest('run-two', [planA]));
    expect(conflict.conflicts).toEqual([`${planA} is claimed by ${candidate.record.path}`]);
  });

  test.each([
    ['superseded', 'is superseded'],
    ['gone', 'is gone'],
    ['changed', 'has changed'],
  ] as const)('an input %s meanwhile is one', async (how, becomes) => {
    const request = intentRequest('run-one', [planC]);
    const later = 'nav/inspections/2031-04-04-later.md';
    const text = recordText(inspected, inspection('old-inspection'), `superseded-by: ${later}\n`);
    if (how === 'superseded') {
      const newer = recordText(later, inspection('later'), `supersedes: ${inspected}\n`);
      host.pushOther({ [inspected]: text, [later]: newer });
    } else if (how === 'changed') {
      host.pushOther({ [inspected]: recordText(inspected, inspection('x', { goal: 'Other.' })) });
    } else {
      plain(host.other, 'rm', '-q', inspected);
      host.pushOther({});
    }
    const candidate = await host.file(request);
    expect(candidate.conflicts).toEqual([`${inspected} ${becomes}`]);
    expect(candidate.outcome).toBe('conflict');
  });

  test.each([
    ['grouped', () => ({ groups: [{ id: 'G1', sources: [host.refTo(planA)] }] })],
    ['was to reconcile', () => ({ reconciles: [host.refTo(planA)] })],
  ])('a plan an inspection %s that was superseded meanwhile is one', async (_, changes) => {
    const request = host.requestOf(inspection('run-two', changes()));
    expect((await host.file(request)).outcome).toBe('filed');
    await host.publish(await host.file(planRequest('run-one')));
    const candidate = await host.file(request);
    expect(candidate.conflicts).toEqual([`${planA} is superseded`]);
    await host.publish(candidate);
    const text = host.held(candidate.record.path);
    const held = readDocument({
      file: { path: candidate.record.path, kind: 'inspection', name: candidate.record.path },
      text,
    });
    const conflict = `${planA} is superseded`;
    expect(held).toMatchObject({ outcome: 'conflict', conflict, reason: conflict });
    expect((await host.file(request)).record).toEqual(candidate.record);
  });

  test('an inspection that concluded nothing promotes nothing', async () => {
    const path = 'nav/inspections/2031-04-04-unsure.md';
    const text = recordText(path, inspection('unsure', { outcome: 'inconclusive' }));
    host.pushOther({ [path]: text });
    const { digest } = host.refTo(inspected);
    const document = intent('run-one', { path, digest }, []);
    expect((await host.file(host.requestOf(document))).conflicts).toEqual([
      `${path} has changed`,
      `${path} is no concluded inspection`,
    ]);
  });

  test('a record that never comes into force needs nothing and supersedes nothing', async () => {
    await host.publish(await host.file(planRequest('run-one')));
    const { run, derivedFrom, replaces } = plan('run-two', host.refTo(intended), [
      host.refTo(planA),
    ]);
    const abandoned = {
      schema: 'puni.plan/1',
      revision: 1,
      run,
      derivedFrom,
      replaces,
      settings: {},
      rounds: [],
      reviews: [],
      unchecked: [],
      stress: 'off',
      outcome: 'abandoned',
      reason: 'No longer wanted.',
    } as const;
    const candidate = await host.file(host.requestOf(abandoned, [host.refTo(planA)]));
    expect(candidate).toMatchObject({ outcome: 'filed', conflicts: [], predecessors: [] });
    const groups = [{ id: 'G1', sources: [host.refTo(planA)] }];
    const dropped = inspection('run-three', { groups, outcome: 'abandoned' });
    expect((await host.file(host.requestOf(dropped))).conflicts).toEqual([]);
  });

  test('an intent whose claims cannot be read stops another from being filed', async () => {
    host.pushOther({ 'nav/intents/2031-04-04-broken.md': recordText(intended) });
    await rejects(
      host.file(intentRequest('run-one', [planC])),
      (caught) =>
        caught instanceof PuniServiceCallDefective && caught.message.includes('broken.md'),
    );
  });
});

describe('a request is refused', () => {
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
    const invalid = { ...inspection('run-one'), goal: '' };
    for (const document of [invalid, inspection('../x')]) {
      await rejects(
        host.file(host.requestOf(document)),
        (caught) => caught instanceof PuniServiceCallRefused && /goal|run id/u.test(caught.message),
      );
    }
    expect(existsSync(join(host.root, '.git', 'puni'))).toBe(false);
  });

  test('whose run already filed other data', async () => {
    await host.publish(await host.file(host.requestOf(inspection('run-one'))));
    await rejects(
      host.file(host.requestOf(inspection('run-one', { goal: 'Other.' }))),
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

describe('the check', () => {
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
      finding(planC, [planC, inspected]),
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

describe('filing at rules epoch 7', () => {
  const place = (status: string) => filed.replace('plans/', `plans/${status}/`);
  const pinned = () => {
    const pin = join(host.state, 'puni.json');
    writeFileSync(pin, readFileSync(pin, 'utf8').replace('"rules":6', '"rules":7'));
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
    const request = host.requestOf(inspection('run-two', { groups: [{ id: 'G1', sources }] }));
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
