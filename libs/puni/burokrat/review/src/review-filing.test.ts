import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { rejects, throws } from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { formatReviewBody } from '@puni-monorepo/shared-records';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';
import type { PuniReviewFilingClaim } from './contract';
import type { PuniTestReviewHost } from './review.test-host';

const scratchDirectories = removeScratchDirectoriesAfterEach();

let host: PuniTestReviewHost;

beforeEach(async () => {
  // eslint-disable-next-line no-restricted-syntax -- a named case fails, not breaks, before what its fixture loads exists
  const { openReviewHost } = await import('./review.test-host');
  host = openReviewHost(scratchDirectories);
});
afterEach(async () => {
  await host.close();
});

const author = 'h_host/u_owner/w_none/h_none/m_none/e_none';

/**
 * The claim a bare review that found nothing makes when filed as `filing` under the host's default
 * title: every such review renders the same but for its Filing bullet. Its body ends in blank
 * lines, which the catalog trims.
 */
function claimFor(
  filing: string,
  {
    commit = host.brief().commit,
    records = host.records,
    createdAt = '2031-04-05T06:07:08.250Z',
  } = {},
): PuniReviewFilingClaim {
  const review = {
    subject: 'Agent-facing diagnostics',
    instruction: 'Check command failures.',
    criteria: [{ id: 'clarity', goal: 'Make diagnostics actionable.' }],
    runs: [0, 0],
    maxRuns: 5,
    stop: 'no-new-findings',
    findings: [],
  } as const;
  return {
    filing,
    draft: {
      kind: 'finding',
      title: 'A review',
      topics: 'review',
      summary: 'Check it.',
      commit,
      rules: host.checkoutRegistry.locate(host.root).registry.rulesVersion,
      author,
      body: `${formatReviewBody({ ...review, filing })}\n\n`,
      date: createdAt.slice(0, 10),
      createdAt,
    },
    records: { root: records, type: 'system-records' },
    findings: [],
  };
}

// The filing claim the journal holds beside `state` while its filing is under way, written as the
// raw file a stopped filing leaves.
function plantClaim(state: string, claim: PuniReviewFilingClaim): string {
  const path = `${state}.claim.json`;
  writeFileSync(path, `${JSON.stringify(claim)}\n`);
  return path;
}

// A bare commit review journaled at `name` beside the checkouts and completed with nothing found.
async function completedReview(name: string, cwd?: string): Promise<string> {
  const state = join(host.parent, name);
  await host.start(state, cwd === undefined ? {} : { cwd });
  await host.complete(state, cwd === undefined ? {} : { cwd });
  return state;
}

function recordsIn(root: string): readonly string[] {
  return readdirSync(root, { recursive: true })
    .map(String)
    .filter((path) => path.endsWith('.md') && path !== 'AGENTS.md' && path !== 'CLAUDE.md');
}

describe('[p20] review filing', () => {
  test('a claimed draft filed through the catalog and read back is recognised in its stored form, and one differing in its filing id or commit is not', async () => {
    const claim = claimFor('filing-1');
    const files = host.checkoutFiles.open(host.records, 'system-records');
    const path = host.recordsCatalog.file(files, {
      ...claim.draft,
      createdAt: new Date(claim.draft.createdAt),
    });
    const text = readFileSync(join(host.records, path), 'utf8');
    expect(text).toContain('\ncreated-at: 2031-04-05T06:07:08Z\n');
    expect(text).toContain('\n---\n\n# Review\n');
    expect(text).toEndWith('No findings.\n');

    const own = await completedReview('own.json');
    plantClaim(own, claim);
    expect(await host.file(own)).toEqual({ path, findings: [] });

    for (const [name, other] of [
      ['other-filing.json', claimFor('filing-2')],
      ['other-commit.json', claimFor('filing-1', { commit: 'e'.repeat(40) })],
    ] as const) {
      const state = await completedReview(name);
      const planted = plantClaim(state, other);
      await rejects(host.file(state), {
        message: new RegExp(`^${path} already exists in the records repository`, 'u'),
      });
      expect(existsSync(planted)).toBe(false);
    }
    expect(readFileSync(join(host.records, path), 'utf8')).toBe(text);
    expect(recordsIn(host.records)).toEqual([path]);
  });

  test("two bare journals whose reviews render alike never adopt each other's record, on a fresh claim or a resumed one", async () => {
    const first = await completedReview('first.json');
    const second = await completedReview('second.json');
    const filed = await host.file(first);
    const held = readFileSync(join(host.records, filed.path), 'utf8');
    const taken = new RegExp(`^${filed.path} already exists in the records repository`, 'u');

    await rejects(host.file(second), { message: taken });
    expect(existsSync(`${second}.claim.json`)).toBe(false);

    const createdAt = /\ncreated-at: (\S+)\n/u.exec(held)?.[1];
    if (createdAt === undefined) throw new Error(`${filed.path} holds no created-at stamp`);
    const planted = plantClaim(second, claimFor('filing-2', { createdAt }));
    await rejects(host.file(second), { message: taken });
    expect(existsSync(planted)).toBe(false);

    expect(await host.file(first)).toEqual(filed);
    expect(readFileSync(join(host.records, filed.path), 'utf8')).toBe(held);
    expect(recordsIn(host.records)).toEqual([filed.path]);
  });

  test('a claim of a kind this CLI does not file says to finish it with the CLI that made it', async () => {
    const otherKind = (claim: PuniReviewFilingClaim) => ({
      ...claim,
      draft: { ...claim.draft, kind: 'another-kind', rules: 7 },
    });
    const saved = await completedReview('saved.json');
    const savedCommit = 'c'.repeat(40);
    writeFileSync(join(host.parent, 'cli-commit'), `${savedCommit}\n`);
    mkdirSync(join(host.parent, 'unsaved'));
    const unsaved = await completedReview(join('unsaved', 'review.json'));

    for (const [state, cli] of [
      [
        saved,
        `finish the filing with the CLI built from commit ${savedCommit}, saved in ${join(host.parent, 'cli-commit')}`,
      ],
      [
        unsaved,
        `finish the filing with the CLI that made it (${join(host.parent, 'unsaved', 'cli-commit')} names no commit)`,
      ],
    ] as const) {
      const claim = `${JSON.stringify(otherKind(claimFor('filing-1')))}\n`;
      const planted = `${state}.claim.json`;
      writeFileSync(planted, claim);
      const refusal = await host.file(state).then(
        () => {
          throw new Error(`${planted} of another kind was filed`);
        },
        (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)),
      );
      expect(refusal).toContain(
        `${planted} claims a record of kind another-kind at rules version 7`,
      );
      expect(refusal).toContain(cli);
      expect(refusal).toContain('keep the claim in place');
      expect(refusal).not.toContain('move it aside');
      expect(readFileSync(planted, 'utf8')).toBe(claim);
    }
    expect(recordsIn(host.records)).toEqual([]);
  });

  test('a resumed claim files into the records checkout it claimed after the registry resolves a sibling one', async () => {
    const place = scratchDirectories.createDirectory('puni-linked-');
    const worktree = join(place, 'demo');
    host.git(host.root, 'worktree', 'add', '-q', '-b', 'linked', worktree);
    const resolvedRecords = () =>
      realpathSync(
        host.checkoutRegistry.resolve(host.checkoutRegistry.locate(worktree), 'system-records')
          .root,
      );
    expect(resolvedRecords()).toBe(realpathSync(host.records));
    const state = await completedReview('review.json', worktree);
    plantClaim(state, claimFor('filing-1'));

    const sibling = join(place, 'demo-records');
    mkdirSync(sibling);
    writeFileSync(
      join(sibling, 'AGENTS.md'),
      '---\npuni-doc-type: agents\n---\n\n# records\n\nIdeas lie in `ideas/`.\n',
    );
    symlinkSync('AGENTS.md', join(sibling, 'CLAUDE.md'));
    host.git(sibling, 'init', '-q');
    expect(resolvedRecords()).toBe(realpathSync(sibling));

    const filed = await host.file(state, { cwd: worktree });
    expect(recordsIn(host.records)).toEqual([filed.path]);
    expect(recordsIn(sibling)).toEqual([]);
  });
});

describe('[p30] fileReview', () => {
  /** The filing module, imported here so that its absence fails these tests rather than their file. */
  async function filing() {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    return await import('./review-filing');
  }

  let released: unknown[];
  beforeEach(() => {
    released = [];
  });

  const parts = () => ({
    reviewJournal: host.reviewJournal,
    recordsCatalog: host.recordsCatalog,
    checkoutFiles: host.checkoutFiles,
    release: (...args: readonly string[]) => {
      released.push(args);
    },
  });

  const snapshot = {
    snapshot: 'a'.repeat(64),
    snapshotRef: 'refs/puni/snapshots/run-a',
    snapshotCommit: 'b'.repeat(40),
  };

  test('isClaimedRecord tells the claimed record from one filed under another id or commit', async () => {
    const { isClaimedRecord } = await filing();
    const claim = claimFor('filing-1');
    const files = host.checkoutFiles.open(host.records, 'system-records');
    const path = host.recordsCatalog.file(files, {
      ...claim.draft,
      createdAt: new Date(claim.draft.createdAt),
    });
    const text = readFileSync(join(host.records, path), 'utf8');

    expect(isClaimedRecord(text, claim)).toBe(true);
    expect(isClaimedRecord(text, claimFor('filing-2'))).toBe(false);
    expect(isClaimedRecord(text, { ...claim, filing: 'filing-2' })).toBe(false);
    expect(isClaimedRecord(text, claimFor('filing-1', { commit: 'e'.repeat(40) }))).toBe(false);
    expect(isClaimedRecord('not a record\n', claim)).toBe(false);
  });

  test('releases the snapshot once, on the call that files the journal, and keeps it on a refused claim', async () => {
    const { fileReview } = await filing();
    const state = join(host.parent, 'review.json');
    const refused = join(host.parent, 'refused.json');
    for (const path of [state, refused]) {
      host.reviewJournal.create(path, { ...host.brief(), ...snapshot });
    }
    const filed = fileReview(parts(), state, () => claimFor('filing-1'));
    const claimedAnew = () => {
      throw new Error('a filed journal claims nothing anew');
    };

    expect(fileReview(parts(), state, claimedAnew)).toEqual(filed);
    expect(host.reviewJournal.filedReview(state)).toEqual(filed);
    expect(released).toEqual([[host.root, snapshot.snapshotRef, snapshot.snapshotCommit]]);

    throws(() => fileReview(parts(), refused, () => claimFor('filing-2')), {
      message: new RegExp(`^${filed.path} already exists`, 'u'),
    });
    expect(host.reviewJournal.filingClaim(refused)).toBeUndefined();
    expect(host.reviewJournal.filedReview(refused)).toBeUndefined();
    expect(released).toHaveLength(1);
  });
});
