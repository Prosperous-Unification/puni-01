import { afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { doesNotThrow, equal, ok, throws } from 'node:assert/strict';
import { checkoutModule, formatRegistry } from '@puni-monorepo/shared-checkout';
import {
  calibratePoints,
  planConfidence,
  type PuniWorkflowPoint,
} from '@puni-monorepo/shared-points';
import { digestOfDraft } from '@puni-monorepo/shared-drafting';
import { planningModule, planSettings } from '@puni-monorepo/shared-planning';
import { acceptedForm2Digest, judgeForm2, judgeForm2Acceptance } from '@puni-monorepo/shared-plan';
import type { PuniPlanForm2 } from '@puni-monorepo/shared-records';
import {
  recordsModule,
  readRecordBody,
  recordNameOf,
  referToRecord,
} from '@puni-monorepo/shared-records';
import { PuniServiceCallDefective, PuniServiceCallRefused } from '@puni-monorepo/shared-service';
import {
  fixtureRemotes,
  createMemoryHost,
  nodeHostModule,
  runGit,
  writeRepositoryFile,
  removeScratchDirectoriesAfterEach,
  ignoreCallerGitConfig,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import { createFiledPlans } from './filed-plans.resource';
import { draft, filed, settings, waive } from './plan.test-host';
import {
  document as form2,
  reaccepted,
  point as settled,
  read as readForm2,
} from './form-2.test-host';
import { accepted, planRecord } from './wbs-plan.test-host';

type Accepted = Extract<PuniPlanForm2, { outcome: 'accepted' }>;

const path = 'nav/plans/2031-04-01-a.md';
const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const container of open.splice(0)) await container.close();
});

/** Reads the plan record of `document`, which the remote has and the checkout does not. */
function read(document: unknown, link = '', others: Readonly<Record<string, string>> = {}) {
  const host = createMemoryHost({
    '/w/demo/puni.json': formatRegistry('system-state', fixtureRemotes, 6),
    '/w/demo-records/AGENTS.md': '# records\n',
    [`/w/remote/${path}`]: planRecord(document).replace('\n---\n', `\n${link}---\n`),
    ...Object.fromEntries(
      Object.entries(others).map(([name, text]) => [`/w/remote/${name}`, text]),
    ),
  });
  const container = DiBag.createBuilder()
    .withInstalledModules([checkoutModule, recordsModule])
    .withServices(host.services)
    .buildContainer();
  open.push(container);
  return createFiledPlans({
    checkoutRegistry: container.resolve('checkoutRegistry'),
    remoteRecords: {
      read: (root, work) => {
        equal(root, '/w/demo-records');
        return work(container.resolve('checkoutFiles').open('/w/remote', 'system-records'));
      },
    },
    recordsCatalog: container.resolve('recordsCatalog'),
    clock: container.resolve('clock'),
  }).read('/w/demo', path);
}

/** A plan a committed settings file put in force. */
function unattended(): PuniPlanForm2 {
  return filed(draft(), { resolved: waive(settings) });
}

test('[p10] a plan accepted as it is, by its owner or a waiver, is read', () => {
  for (const document of [accepted(draft()), unattended()]) {
    expect(read(document).plan.goal).toBe('Do it.');
  }
});

const newer = 'nav/plans/2031-04-02-b.md';

test.each([
  ['it', `superseded-by: ${newer}\n`, ''],
  ['the newer one', '', `supersedes: nav/plans/x.md, ${path}\n`],
  ['both', `superseded-by: ${newer}\n`, `supersedes: ${path}\n`],
])(
  '[p20] a superseded plan is refused, naming the newer one, when %s says so',
  (_what, own, theirs) => {
    const text = planRecord().replace('\n---\n', `\n${theirs}---\n`);
    throws(
      () => read(accepted(draft()), own, { [newer]: text }),
      (caught) =>
        caught instanceof PuniServiceCallRefused &&
        caught.message.startsWith(`${path} is superseded by ${newer}`),
    );
  },
);

test.each<[string, (document: Accepted) => object, () => PuniPlanForm2]>([
  [
    'another draft than was accepted',
    ({ plan }) => ({ plan: { ...plan, goal: 'Other.' } }),
    () => accepted(draft()),
  ],
  ['no review that accepts it', () => ({ reviews: [] }), () => accepted(draft())],
  ['no stamp of that review', () => ({ rounds: [] }), () => accepted(draft())],
  ['a waiver of other settings', () => ({ settings: { ...settings, commit: null } }), unattended],
])('[p20] a plan with %s is not exported', (_what, change, made) => {
  const document = made() as Accepted;
  throws(
    () => read({ ...document, ...change(document) }),
    (caught) =>
      caught instanceof PuniServiceCallDefective &&
      caught.message.startsWith(`${path} was not accepted as it is: `),
  );
});

test('[p20] a plan of form 2 its owner accepted as it is is read', () => {
  expect(read(form2).plan.goal).toBe('Tea.');
});

test('[p20] a plan of form 2 that is not accepted is refused', () => {
  throws(
    () => read({ ...form2, outcome: 'rejected', acceptance: undefined }),
    (caught) =>
      caught instanceof PuniServiceCallRefused &&
      caught.message === `${path} is rejected; only an accepted plan is exported`,
  );
});

test('[p20] a plan of form 2 its owner accepted that fails its checks is not exported', () => {
  const points = [{ ...settled, confidence: 90 }];
  const scored = points as readonly PuniWorkflowPoint[];
  const failing = reaccepted({
    ...form2,
    points,
    confidence: planConfidence(scored),
    calibration: calibratePoints(scored),
  });
  const held = readForm2(failing);
  expect(judgeForm2Acceptance(held)).toBeUndefined();
  const reason =
    'the forecast of the point f-1 adds to more than 100%, or its recommendation or confidence is not what its chances make';
  expect(judgeForm2(held, Infinity)).toEqual([{ code: 'point-forecast', reason }]);
  throws(
    () => read(failing),
    (caught) =>
      caught instanceof PuniServiceCallDefective &&
      caught.message === `${path} cannot be exported: ${reason}`,
  );
});

test('[p20] a plan of form 2 that holds other work than its owner accepted is not exported', () => {
  const resized = { ...form2, size: 'small' } as const;
  const held = readForm2(resized);
  expect(judgeForm2(held, Infinity)).toEqual([]);
  const holds = acceptedForm2Digest(held);
  const problem = `its owner accepted ${form2.acceptance.digest}, and it holds ${holds}`;
  throws(
    () => read(resized),
    (caught) =>
      caught instanceof PuniServiceCallDefective &&
      caught.message === `${path} was not accepted as it is: ${problem}`,
  );
});

describe('[p10] confirmed plan adoption', () => {
  const scratch = removeScratchDirectoriesAfterEach();
  ignoreCallerGitConfig();
  test('Retry, stale predecessor and racing claim', () => {
    for (const winner of ['adoption', 'claim']) {
      const parent = scratch.createDirectory('adoption-');
      const state = join(parent, 'demo');
      const root = join(parent, 'demo-records');
      const origin = join(parent, 'records.git');
      const checkout = join(parent, 'read');
      const adopting = join(parent, 'adopting');
      const claiming = join(parent, 'claiming');
      writeRepositoryFile(state, 'puni.json', formatRegistry('system-state', fixtureRemotes, 7));
      const grant = {
        repository: 'Prosperous-Unification/puni-01',
        target: 'main',
        scope: 'routine-source-delivery',
        ownerDecisionRef: 'nav/decisions/source.md#instruction',
      };
      const policy = { schemaVersion: 2, owner: { sourceMergeGrant: grant } };
      writeRepositoryFile(root, 'nav/settings/plan/default.json', JSON.stringify(policy));
      writeRepositoryFile(root, 'AGENTS.md', '# records\n');
      runGit(parent, ['init', '-q', '--bare', '-b', 'main', origin]);
      runGit(root, ['init', '-q', '-b', 'main']);
      runGit(root, ['config', 'user.name', 'fixture']);
      runGit(root, ['config', 'user.email', 'fixture@example.invalid']);
      runGit(root, ['config', 'commit.gpgSign', 'false']);
      runGit(root, ['config', 'core.hooksPath', '.git/hooks']);
      runGit(root, ['remote', 'add', 'origin', origin]);
      runGit(root, ['add', 'AGENTS.md', 'nav/settings/plan/default.json']);
      runGit(root, ['commit', '-qm', 'Begin records']);
      runGit(root, ['push', '-qu', 'origin', 'main']);
      const container = DiBag.createBuilder()
        .withInstalledModules([nodeHostModule, checkoutModule, recordsModule, planningModule])
        .buildContainer();
      open.push(container);
      const git = container.resolve('git');
      const catalog = container.resolve('recordsCatalog');
      const filesAt = (directory: string) =>
        container.resolve('checkoutFiles').open(directory, 'system-records');
      const fields = {
        kind: 'plan',
        rules: 7,
        status: '020-confirmed',
        author: 'h_box/u_owner/w_plan/h_none/m_none/e_none',
        commit: 'abc1234',
        date: '2031-04-05',
        topics: 'tea',
        summary: 'Tea.',
      } as const;
      const original = reaccepted({
        ...form2,
        points: [{ ...settled, resolution: { ...settled.resolution, round: 'S1' } }],
      });
      const earlier = catalog.file(filesAt(root), {
        ...fields,
        title: 'Tea',
        body: readRecordBody(planRecord(original)),
      });
      const commitOf = (committed: { commit: string } | { failure: string }) => {
        if ('failure' in committed) throw new Error(committed.failure);
        return committed.commit;
      };
      const push = (directory: string, base: string, commit: string) =>
        git.pushCommit(directory, { remote: 'origin', branch: 'main', base, commit });
      const first = commitOf(git.fetchDefaultBranch(root, 'origin'));
      const base = commitOf(git.commitPaths(root, [earlier], 'File Tea'));
      expect(push(root, first, base)).toEqual({ pushed: true });
      const ref = referToRecord(recordNameOf(earlier), filesAt(root).readText(earlier));
      const query = earlier + '#' + ref.digest;
      const reader = createFiledPlans({
        recordsCatalog: catalog,
        clock: container.resolve('clock'),
        checkoutRegistry: container.resolve('checkoutRegistry'),
        remoteRecords: {
          read: (_, work) => {
            const at = commitOf(git.fetchDefaultBranch(root, 'origin'));
            expect(git.addDetachedWorktree(root, checkout, at)).toEqual({ changed: true });
            try {
              return work(filesAt(checkout));
            } finally {
              git.removeWorktree(root, checkout, { force: true });
            }
          },
        },
      });

      for (const checkout of [adopting, claiming])
        expect(git.addDetachedWorktree(root, checkout, base)).toEqual({ changed: true });
      const resolveSettings = (set?: string) =>
        container
          .resolve('planningSettings')
          .resolve({ root, commit: base, definition: planSettings, set });
      const pin = resolveSettings();
      const effective = ({ values, strictnessSettings }: typeof pin) => ({
        values,
        strictnessSettings,
      });
      const deliveryTarget = { repository: grant.repository, branch: grant.target };
      const instruction = { by: 'puni', round: 'S2', words: 'Release merge for the tea plan.' };
      const linked = readForm2({
        ...original,
        schema: 'puni.plan/9',
        rounds: [
          ...original.rounds,
          { ...original.rounds[0], id: 'S2', node: 'ask' },
          { ...original.rounds[0], id: 'S3', node: 'review' },
        ],
        mergeDecision: instruction,
        deliveryTarget,
        settings: pin,
        agentAttempts: 0,
        discoveryAttempts: 0,
        stops: [],
        acceptedDigest: '0'.repeat(64),
        replaces: [ref],
        plan: {
          ...form2.plan,
          mayMerge: true,
          record: { ...form2.plan.record, title: 'Adopt Tea' },
          dispositions: [
            {
              from: { ref, workItem: '1' },
              outcome: 'became',
              items: ['1'],
              reason: 'Carry the accepted work.',
            },
          ],
        },
      });
      const acceptedDigest = acceptedForm2Digest(linked);
      const successor = readForm2({
        ...linked,
        acceptedDigest,
        acceptance: { ...linked.acceptance, digest: acceptedDigest },
        reviews: linked.reviews.map((review) => ({ ...review, digest: acceptedDigest })),
      });
      expect(judgeForm2Acceptance(successor)).toBeUndefined();
      const next = catalog.file(filesAt(adopting), {
        ...fields,
        title: successor.plan.record.title,
        supersedes: ref.path,
        body: readRecordBody(planRecord(successor)),
      });
      const adoption = commitOf(git.commitPaths(adopting, [earlier, next], 'Adopt Tea'));
      const moved = catalog.changeStatus(filesAt(claiming), {
        record: earlier,
        status: '030-in-progress',
        author: fields.author,
      });
      const claim = commitOf(git.commitPaths(claiming, [moved.from, moved.path], 'Claim Tea'));
      const commits =
        winner === 'adoption' ? ([adoption, claim] as const) : ([claim, adoption] as const);
      expect(push(root, base, commits[0])).toEqual({ pushed: true });
      expect(push(root, base, commits[1])).toEqual({ moved: true });
      const request = {
        goal: form2.plan.goal,
        deliveryTarget,
        settings: effective(pin),
      };
      const retry = (fields: object = {}) =>
        reader.read(state, query + '@' + digestOfDraft({ ...request, ...fields }));
      if (winner === 'adoption') {
        doesNotThrow(() => retry());
        expect(retry().plan.record.title).toBe(successor.plan.record.title);
        expect(commitOf(git.fetchDefaultBranch(root, 'origin'))).toBe(adoption);
        expect(retry({ size: 'normal' }).plan).toEqual(successor.plan);
        const equivalent = resolveSettings(
          JSON.stringify({ strictness: pin.strictnessSettings?.strictness }),
        );
        expect(equivalent.overrides).not.toEqual(pin.overrides);
        expect(retry({ settings: effective(equivalent) }).plan).toEqual(successor.plan);
        const selector = query + '@' + digestOfDraft(request) + '@';
        expect(reader.read(state, selector + next).plan).toEqual(successor.plan);
        throws(() => reader.read(state, selector + earlier), /no current reciprocal successor/u);
        for (const changed of [
          { goal: 'Coffee.' },
          { size: 'small' },
          { deliveryTarget: { ...deliveryTarget, branch: 'other' } },
          {
            settings: effective(resolveSettings('{"owner":{"mergeReservation":"owner"}}')),
          },
        ]) {
          throws(() => retry(changed), /no current reciprocal successor/u);
        }
        throws(
          () => reader.read(state, earlier + '#' + '0'.repeat(64)),
          /changed or is no longer confirmed/u,
        );
        // A separately accepted revision with the same request can still change the work or
        // omit the personal release. Neither is a recovery of the selected adoption.
        const linkedText = filesAt(adopting).readText(next);
        const linkedBody = readRecordBody(linkedText);
        ok(linkedBody);
        const header = linkedText.slice(0, -linkedBody.length);
        let previous = adoption;
        for (const revision of [
          { ...successor, mergeDecision: undefined },
          {
            ...successor,
            plan: {
              ...successor.plan,
              workItems: successor.plan.workItems.map((work) => ({
                ...work,
                touches: ['src/coffee.ts'],
              })),
            },
          },
        ]) {
          const digest = acceptedForm2Digest(readForm2(revision));
          const amended = readForm2({
            ...revision,
            acceptedDigest: digest,
            acceptance: { ...successor.acceptance, digest },
            reviews: successor.reviews.map((review) => ({ ...review, digest })),
          });
          expect(judgeForm2Acceptance(amended)).toBeUndefined();
          const body = readRecordBody(planRecord(amended));
          ok(body);
          writeRepositoryFile(adopting, next, header + body);
          const updated = commitOf(git.commitPaths(adopting, [next], 'Revise Tea'));
          expect(push(adopting, previous, updated)).toEqual({ pushed: true });
          throws(() => retry(), /no current reciprocal successor/u);
          previous = updated;
        }
        // Neither a matching title nor a one-way pointer establishes a current successor.
        const unlinked = linkedText.replace(
          'supersedes: ' + ref.path,
          'supersedes: nav/plans/other.md',
        );
        writeRepositoryFile(adopting, next, unlinked);
        const bad = commitOf(git.commitPaths(adopting, [next], 'Break the reciprocal link'));
        expect(push(adopting, previous, bad)).toEqual({ pushed: true });
        throws(() => retry(), /no current reciprocal successor/u);
      } else throws(() => retry(), /changed or is no longer confirmed/u);
    }
  });
});
