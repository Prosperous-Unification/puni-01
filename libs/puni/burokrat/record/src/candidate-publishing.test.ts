import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { formatRegistry } from '@puni-monorepo/shared-checkout';
import { PuniServiceCallDefective, PuniServiceCallRefused } from '@puni-monorepo/shared-service';
import {
  fixtureRemotes,
  removeScratchDirectoriesAfterAll,
  removeScratchDirectoriesAfterEach,
  testEnv,
  writeRepositoryFile,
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
import type { PuniRecordCandidate } from '@puni-monorepo/shared-records';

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

/** The request of the plan this file publishes. */
function request() {
  const refs = [host.refTo(planA), host.refTo(planB)];
  return host.requestOf(plan('run-one', refs), refs);
}

/** The commits on the remote that changed the record. */
function filings(): string[] {
  return plain(host.remote, 'log', '--format=%H', 'refs/heads/trunk', '--', 'nav/plans').split(
    '\n',
  );
}

const published = { kind: 'published', branch: 'trunk' } as const;

test('[p20] independent source repositories can publish to the same records history', async () => {
  const replacement = join(dirname(host.state), 'replacement');
  writeRepositoryFile(
    replacement,
    'puni.json',
    formatRegistry(
      'system-state',
      {
        ...fixtureRemotes,
        'system-state': 'https://github.com/acme/replacement',
      },
      6,
    ),
  );

  let base = host.tip();
  for (const [root, name] of [
    [host.state, 'First source'],
    [replacement, 'Replacement source'],
  ] as const) {
    plain(root, 'init', '-q');
    const body = `# ${name}\n\nEvidence from ${name}.\n`;
    writeRepositoryFile(root, 'evidence.md', body);
    plain(root, 'add', '--', 'puni.json', 'evidence.md');
    plain(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', name);
    const commit = plain(root, 'rev-parse', 'HEAD');
    const from = testEnv(root);
    const input = host.requestOf(plan(name.toLowerCase().replaceAll(' ', '-'), []), [], {
      title: name,
      commit,
      body: readFileSync(join(root, 'evidence.md'), 'utf8'),
    });
    const candidate = await host.file(input, from);
    expect(candidate.base).toBe(base);
    expect(await host.check(candidate, from)).toEqual({ blocks: [], others: [] });
    expect(await host.publish(candidate, from)).toMatchObject({
      ...published,
      commit: candidate.commit,
    });
    expect(host.held(candidate.record.path)).toContain(`\ncommit: ${commit}\n`);
    expect(host.held(candidate.record.path)).toContain(body);
    base = candidate.commit;
  }
  expect(host.tip()).toBe(base);
  expect(filings()).toHaveLength(3);
});

describe('[p20] the files of a filing', () => {
  test('a file of a filing that holds a credential blocks the candidate, naming it', async () => {
    const token = ['ghp', '0'.repeat(36)].join('_');
    const path = `dash/mockups/${'d'.repeat(64)}/login.html`;
    const start = host.tip();
    const candidate = await host.file({
      ...request(),
      files: [{ path, text: `<input value="${token}">\n` }],
    });
    const { blocks } = await host.check(candidate);
    expect(blocks).toEqual([expect.objectContaining({ rule: 'records.secrets', path })]);
    await rejects(
      host.publish(candidate),
      (caught) => caught instanceof PuniServiceCallRefused && caught.message.includes(path),
    );
    expect(host.tip()).toBe(start);
  });
});

describe('[p20] a remote that moved', () => {
  test('is answered, and the record is filed again on what it has', async () => {
    const first = await host.file(request());
    const theirs = host.pushOther({ 'dash/a.txt': 'a' });
    expect(await host.publish(first)).toEqual({ kind: 'moved' });
    expect(host.tip()).toBe(theirs);
    const second = await host.file(request());
    expect(second).toMatchObject({ outcome: 'filed', base: theirs, record: first.record });
    expect(await host.publish(second)).toMatchObject({ ...published, commit: second.commit });
    expect(host.tip()).toBe(second.commit);
  });

  test('while it is pushed to is answered too', async () => {
    const candidate = await host.file(request());
    let theirs = '';
    host.onGit((args, make) => {
      if (args[0] === 'push') theirs = host.pushOther({ 'dash/a.txt': 'a' });
      return make();
    });
    expect(await host.publish(candidate)).toEqual({ kind: 'moved' });
    expect(host.tip()).toBe(theirs);
  });

  test('back to before the base while it is pushed to does not get that again either', async () => {
    const start = host.tip();
    host.pushOther({ 'dash/a.txt': 'a' });
    const candidate = await host.file(request());
    host.onGit((args, make) => {
      if (args[0] === 'push') plain(host.remote, 'update-ref', 'refs/heads/trunk', start);
      return make();
    });
    expect(await host.publish(candidate)).toEqual({ kind: 'moved' });
    expect(host.tip()).toBe(start);
  });

  test('back to before the base does not get what was taken out of it again', async () => {
    const start = host.tip();
    const theirs = host.pushOther({ 'dash/a.txt': 'a' });
    const candidate = await host.file(request());
    expect(candidate.base).toBe(theirs);
    plain(host.remote, 'update-ref', 'refs/heads/trunk', start);
    expect(await host.publish(candidate)).toEqual({ kind: 'moved' });
    expect(host.tip()).toBe(start);
  });
});

describe('[p30] a push whose answer is lost', () => {
  /** Publishes `candidate` so that the push lands and its answer does not, then pushes another commit. */
  async function lose(candidate: PuniRecordCandidate): Promise<string> {
    host.onGit((args, make) => {
      const made = make();
      return args[0] === 'push' ? { exitCode: 128, stdout: '', stderr: 'connection lost' } : made;
    });
    await rejects(
      host.publish(candidate),
      (caught) =>
        caught instanceof PuniServiceCallDefective && caught.message.includes('connection lost'),
    );
    host.onGit((_args, make) => make());
    expect(host.tip()).toBe(candidate.commit);
    return host.pushOther({ 'dash/a.txt': 'a' });
  }

  test('is found when asked again, under another push', async () => {
    const candidate = await host.file(request());
    const theirs = await lose(candidate);
    const pushed: string[] = [];
    host.onGit((args, make) => {
      if (args[0] === 'push') pushed.push(args.join(' '));
      return make();
    });
    const outcome = await host.publish(candidate);
    expect(outcome).toMatchObject({ ...published, commit: candidate.commit, notes: [] });
    expect(pushed).toEqual([]);
    expect(host.tip()).toBe(theirs);
    expect(plain(host.root, 'rev-parse', 'HEAD')).toBe(theirs);
  });

  test('and lands after the tip was read is what the shared checkout is forwarded to', async () => {
    const candidate = await host.file(request());
    host.onGit((args, make) => {
      if (args[0] !== 'fetch') return make();
      const made = make();
      host.onGit((_args, next) => next());
      plain(host.root, 'push', '-q', 'origin', `${candidate.commit}:trunk`);
      return made;
    });
    expect(await host.publish(candidate)).toMatchObject({ ...published, checkout: 'forwarded' });
    expect(plain(host.root, 'rev-parse', 'HEAD')).toBe(candidate.commit);
  });

  test('and is filed again is not filed twice', async () => {
    const candidate = await host.file(request());
    const theirs = await lose(candidate);
    const again = await host.file(request());
    expect(again).toEqual({ ...candidate, base: theirs, commit: theirs });
    expect(await host.publish(again)).toMatchObject({ ...published, commit: theirs });
    expect(host.tip()).toBe(theirs);
    expect(filings()).toHaveLength(2);
  });
});

describe('[p20] a push refused otherwise', () => {
  test('by a hook of the remote is blocked, naming why, and can be tried again', async () => {
    const start = host.tip();
    const candidate = await host.file(request());
    const hook = join(host.remote, 'hooks', 'pre-receive');
    writeFileSync(hook, '#!/bin/sh\necho policy says no >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    const pushes: string[] = [];
    host.onGit((args, make) => {
      if (args[0] === 'push') pushes.push(args.join(' '));
      return make();
    });
    await rejects(
      host.publish(candidate),
      (caught) =>
        caught instanceof PuniServiceCallDefective && caught.message.includes('policy says no'),
    );
    expect(pushes.filter((push) => /--force(?!-with-lease=)|\+/u.test(push))).toEqual([]);
    expect(pushes).toHaveLength(1);
    expect(host.tip()).toBe(start);
    chmodSync(hook, 0o644);
    expect(await host.publish(candidate)).toMatchObject(published);
    expect(host.tip()).toBe(candidate.commit);
  });
});

describe('[p20] the shared checkout', () => {
  test('with changes is kept as it is, and the answer says to pull', async () => {
    const start = host.tip();
    const path = join(host.root, planA);
    writeFileSync(path, `${readFileSync(path, 'utf8')}mine\n`);
    const candidate = await host.file(request());
    const outcome = await host.publish(candidate);
    expect(outcome).toMatchObject({ ...published, checkout: 'kept' });
    expect(outcome.kind === 'published' ? outcome.notes.join() : '').toContain('pull it yourself');
    expect(host.tip()).toBe(candidate.commit);
    expect(plain(host.root, 'rev-parse', 'HEAD')).toBe(start);
    expect(readFileSync(path, 'utf8')).toEndWith('mine\n');
  });

  test.each([
    [
      'an untracked file',
      (root: string) => {
        writeFileSync(join(root, 'mine.txt'), 'mine');
      },
    ],
    [
      'a staged file',
      (root: string) => {
        writeFileSync(join(root, 'mine.txt'), 'mine');
        plain(root, 'add', 'mine.txt');
      },
    ],
    [
      'a commit of its own',
      (root: string) => {
        plain(root, 'commit', '-q', '--allow-empty', '-m', 'mine');
      },
    ],
    [
      'another branch checked out',
      (root: string) => {
        plain(root, 'checkout', '-q', '-b', 'mine');
      },
    ],
    [
      'no branch checked out',
      (root: string) => {
        plain(root, 'checkout', '-q', '--detach');
      },
    ],
  ] as const)('with %s is kept too', async (_what, change) => {
    change(host.root);
    const head = plain(host.root, 'rev-parse', 'HEAD');
    const status = plain(host.root, 'status', '--porcelain');
    const candidate = await host.file(request());
    expect(await host.publish(candidate)).toMatchObject({ ...published, checkout: 'kept' });
    expect(host.tip()).toBe(candidate.commit);
    expect(plain(host.root, 'rev-parse', 'HEAD')).toBe(head);
    expect(plain(host.root, 'status', '--porcelain')).toBe(status);
    plain(host.root, 'rev-parse', 'HEAD');
  });
});

describe('[p30] a candidate that is not one file made', () => {
  test.each(['../../../../mine', '..', ''])('with the run %p is refused', async (run) => {
    const candidate = await host.file(request());
    const mine = join(dirname(host.root), 'mine');
    plain(host.root, 'worktree', 'add', '-q', '--detach', mine);
    for (const attempt of [host.check, host.publish]) {
      await rejects(
        attempt({ ...candidate, run }),
        (caught) => caught instanceof PuniServiceCallRefused && caught.message.includes('run id'),
      );
    }
    expect(plain(mine, 'rev-parse', 'HEAD')).toBe(candidate.base);
    expect(host.tip()).toBe(candidate.base);
  });

  test('whose commit is not one commit on its base is refused, and nothing is pushed', async () => {
    const candidate = await host.file(request());
    const make = (...parents: string[]) =>
      plain(
        host.root,
        ...['commit-tree', '-m', 'x', ...parents.flatMap((parent) => ['-p', parent])],
        `${candidate.commit}^{tree}`,
      );
    const besideBase = make(candidate.base);
    for (const commit of [
      make(candidate.commit),
      make(),
      make(candidate.base, besideBase),
      candidate.commit,
    ]) {
      const base = commit === candidate.commit ? make(candidate.base) : candidate.base;
      await rejects(
        host.publish({ ...candidate, base, commit }),
        (caught) =>
          caught instanceof PuniServiceCallRefused && caught.message.includes('one commit on'),
      );
    }
    expect(host.tip()).toBe(candidate.base);
  });

  test('can publish a merge whose other parent is already in the base history', async () => {
    const ancestor = host.tip();
    const base = host.pushOther({ 'dash/a.txt': 'a' });
    const candidate = await host.file(request());
    const commit = plain(
      host.root,
      'commit-tree',
      '-m',
      'merge',
      '-p',
      ancestor,
      '-p',
      base,
      `${candidate.commit}^{tree}`,
    );
    expect(await host.publish({ ...candidate, commit })).toMatchObject({ ...published, commit });
    expect(host.tip()).toBe(commit);
  });
});

/** A step, and the run of git in it that changes something. */
const changes = [
  ['file', 'fetch'],
  ['file', 'worktree add'],
  ['file', 'add'],
  ['file', 'commit'],
  ['check', 'worktree remove'],
  ['check', 'worktree add'],
  ['publish', 'push'],
  ['publish', 'worktree remove'],
  ['publish', 'merge'],
] as const;

describe('[p30] a crash, then the step again', () => {
  test.each(changes)(
    'in %s, once git %s ran: the record is published once, and nothing is left',
    async (step, at) => {
      const crash = new Error('crash');
      /** Runs `work`, crashing it first when it is `step`. */
      const crashed = async <Answer>(name: string, work: () => Promise<Answer>) => {
        if (name === step) {
          host.onGit((args, make) => {
            const made = make();
            const isPlanned = args.includes('--dry-run');
            const run = args[0] === '-c' ? args.slice(2) : args;
            if (run.join(' ').startsWith(`${at} `) && !isPlanned) throw crash;
            return made;
          });
          await rejects(work(), (caught) => caught === crash);
          host.onGit((_args, make) => make());
        }
        return work();
      };
      const start = host.tip();
      const candidate = await crashed('file', () => host.file(request()));
      expect(host.tip()).toBe(start);
      expect(await crashed('check', () => host.check(candidate))).toEqual({
        blocks: [],
        others: [],
      });
      expect(await crashed('publish', () => host.publish(candidate))).toMatchObject({
        ...published,
        checkout: 'forwarded',
        notes: [],
      });
      expect(host.tip()).toBe(candidate.commit);
      expect(filings()).toEqual([candidate.commit, start]);
      expect(host.listed('plans')).toContain(filed);
      expect(host.worktrees()).toEqual([]);
      expect(plain(host.root, 'rev-parse', 'HEAD')).toBe(candidate.commit);
      expect(await host.publish(candidate)).toMatchObject({ ...published, notes: [] });
      expect(filings()).toHaveLength(2);
    },
  );
});

describe('[p20] the current records', () => {
  test('are those of the remote, whatever the shared checkout holds, and leave no worktree', async () => {
    host.pushOther({ [planA]: 'x' });
    await rejects(host.current('plan'), PuniServiceCallDefective);
    host.pushOther({ [planA]: recordText(planA) });
    writeFileSync(join(host.root, planA), 'changed here');
    const listed = await host.current('plan');
    expect(listed.map(({ ref }) => ref.path)).toEqual([planA, planB, planC]);
    expect(listed[0]?.ref).toEqual(host.refTo(planA));
    expect(host.worktrees()).toEqual([]);
  });

  test('are refused for another repository, and for a run that cannot name a directory', async () => {
    const elsewhere = { ...host.repository, root: host.other };
    await rejects(host.current('plan', elsewhere), PuniServiceCallRefused);
    await rejects(host.current('plan', host.repository, '../x'), PuniServiceCallRefused);
  });
});

describe('[p20] a filing names the run that filed it', () => {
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

  test('a filing that completes an idea is published as one commit naming the run that filed it', async () => {
    const pin = join(host.state, 'puni.json');
    writeFileSync(
      pin,
      readFileSync(pin, 'utf8').replace('"rules-version":6', '"rules-version":14'),
    );
    host.pushOther({ [idea]: ideaText });
    const start = host.tip();
    const candidate = await host.file(
      host.requestOf(plan('run-ideas', []), [], {
        at: '2031-04-05T06:07:08.000Z',
        completes: [{ path: idea, digest: 'a'.repeat(64) }],
      }),
    );
    const outcome = await host.publish(candidate);
    const message = plain(host.remote, 'log', '-1', '--format=%B', 'refs/heads/trunk');
    expect(message).toBe(`file ${place}\n\nPuni-Run: run-ideas`);
    expect(outcome).toMatchObject({ ...published, commit: candidate.commit });
    expect(plain(host.remote, 'rev-list', `${start}..refs/heads/trunk`)).toBe(candidate.commit);
    const diff = ['diff', '--no-renames', '--name-only', start, candidate.commit];
    expect(plain(host.remote, ...diff).split('\n')).toEqual([idea, done, place]);
  });
});
