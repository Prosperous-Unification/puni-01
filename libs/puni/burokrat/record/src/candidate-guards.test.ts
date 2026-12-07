import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acceptedForm2Digest, judgeForm2 } from '@puni-monorepo/shared-plan';
import { inspectSettings, intentSettings } from '@puni-monorepo/shared-planning';
import { type PuniPlanForm2Draft, referToRecord } from '@puni-monorepo/shared-records';
import { PuniServiceCallDefective, PuniServiceCallRefused } from '@puni-monorepo/shared-service';
import {
  removeScratchDirectoriesAfterAll,
  removeScratchDirectoriesAfterEach,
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
import type { PuniRecordFileInput } from './contract';

const shared = removeScratchDirectoriesAfterAll();
const scratch = removeScratchDirectoriesAfterEach();

/** A user and a password no failure may tell, in two parts so that no line holds a credential. */
const login = ['me', 'hush'].join(':');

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

function request(): PuniRecordFileInput {
  const refs = [host.refTo(planA), host.refTo(planB)];
  return host.requestOf(plan('run-one', host.refTo(intended), refs), refs);
}

/** A plan of form 2 of the run `id` that its owner accepted, by the digest `digest` when given. */
function form2Plan(id: string, digest?: string): PuniRecordFileInput['document'] {
  const at = '2031-04-05T06:07:08.000Z';
  const owner = { kind: 'person', id: 'owner' } as const;
  const work: PuniPlanForm2Draft = {
    record: { title: 'New thing', topics: 'fixtures', summary: 'A new thing.' },
    ...{ goal: 'Do it.', steps: [], dispositions: [], workItems: [] },
    estimating: {
      ...{ method: 'pert', rounding: 'exact', depReach: 'whole-item' },
      pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
    },
    scope: { includes: ['It.'], leavesOut: [] },
    design: {
      ...{ overview: 'It.', requirements: [], components: [] },
      ...{ interfaces: [], risks: [], leftOut: [] },
    },
    finalReview: { id: 'code-quality', version: '1' },
    mayMerge: false,
  };
  const bound = { replaces: [], reshaped: false, size: 'normal' } as const;
  const made = digest ?? acceptedForm2Digest({ plan: work, points: [], ...bound });
  return {
    ...{ schema: 'puni.plan/2', revision: 1, run: { id, startedAt: at, endedAt: at }, ...bound },
    settings: {},
    rounds: [
      {
        ...{ id: 'S1', node: 'review', startedAt: at, endedAt: at, actor: owner, host: 'h' },
        ...{ puni: '1', head: 'abcdef0', tree: 'b'.repeat(64) },
        made: { kind: 'handedOut' },
        refusals: [],
      },
    ],
    reviews: [{ digest: made, verdict: 'accept', by: owner, at }],
    ...{ points: [], confidence: 1 },
    calibration: { brier: { score: null, of: 0 }, recommended: { hits: 0, of: 0 } },
    outcome: 'accepted',
    acceptance: { kind: 'owner', digest: made, by: owner },
    plan: work,
  };
}

describe('a plan of form 2 that says it is accepted', () => {
  test('is filed when what it holds accepts it', async () => {
    const document = form2Plan('run-one');
    if (document.schema !== 'puni.plan/2' || document.outcome !== 'accepted') {
      throw new Error('form2Plan is not an accepted plan of form 2');
    }
    expect(judgeForm2(document, Infinity)).toEqual([]);
    const filed = await host.file(host.requestOf(document));
    expect(filed.outcome).toBe('filed');
  });

  test('is refused when what it holds does not accept it', async () => {
    const other = 'c'.repeat(64);
    const document = form2Plan('run-one', other);
    if (document.schema !== 'puni.plan/2' || document.outcome !== 'accepted') {
      throw new Error('form2Plan is not an accepted plan of form 2');
    }
    const { plan: work, points, replaces, reshaped, size } = document;
    const made = acceptedForm2Digest({ plan: work, points, replaces, reshaped, size });
    const caught = await host.file(host.requestOf(document)).then(
      () => undefined,
      (error: unknown) => error,
    );
    if (!(caught instanceof PuniServiceCallRefused)) throw new Error('the plan was not refused');
    expect(caught.details.reason).toBe(
      `the plan is not accepted by what it holds: its owner accepted ${other}, and it holds ${made}`,
    );
  });
});

/** Has `work` fail as a defect that names `reason`, and no `secret`. */
async function expectDefect(work: () => Promise<unknown>, reason: string, secret = '\0') {
  await rejects(
    work,
    (caught) =>
      caught instanceof PuniServiceCallDefective &&
      caught.message.includes(reason) &&
      !caught.message.includes(secret),
  );
}

describe('a remote that goes elsewhere than the run started with', () => {
  test.each([
    [
      'a push URL of its own',
      ['remote.origin.pushurl', `https://${login}@x.invalid/r`],
      'another place than it is fetched',
    ],
    [
      'a second URL',
      ['remote.origin.url', `https://${login}@x.invalid/r`],
      'and must be from and to one',
    ],
    [
      'a rewritten URL',
      [`url.https://${login}@x.invalid/.insteadOf`, '/'],
      'than the run started with',
    ],
  ] as const)('by %s stops each step', async (_what, config, reason) => {
    const candidate = await host.file(request());
    plain(host.root, 'config', '--add', ...config);
    const steps = [
      () => host.file(request()),
      () => host.check(candidate),
      () => host.publish(candidate),
    ];
    for (const step of steps) await expectDefect(step, reason, 'hush');
    expect(host.tip()).toBe(candidate.base);
  });
});

describe('a file git changes between a commit and the worktree', () => {
  test('is refused by name, and so is the check of its commit', async () => {
    const candidate = await host.file(request());
    host.pushOther({ '.gitattributes': 'nav/plans/*-c.md text eol=crlf\n' });
    await expectDefect(() => host.file(request()), planC);
    const attributes = join(host.root, '.git', 'own-attributes');
    plain(host.root, 'config', 'core.attributesFile', attributes);
    writeFileSync(attributes, 'nav/plans/*-b.md text eol=crlf\n');
    await expectDefect(() => host.check(candidate), planB);
  });

  test('only because this host converts line endings is not one: filing works', async () => {
    plain(host.root, 'config', 'core.autocrlf', 'true');
    const candidate = await host.file(request());
    expect(candidate.outcome).toBe('filed');
    await host.check(candidate);
  });

  test('as it is committed is refused by name', async () => {
    plain(host.root, 'config', 'filter.loud.clean', 'tr a-z A-Z');
    host.pushOther({ '.gitattributes': 'nav/plans/*-new-thing.md filter=loud\n' });
    await expectDefect(() => host.file(request()), 'nav/plans/2031-04-05-new-thing.md');
  });
});

test('a hook that rewrites and stages the record, or another file, is refused by name', async () => {
  const path = 'nav/plans/2031-04-05-new-thing.md';
  const hook = join(host.root, '.git', 'hooks', 'pre-commit');
  mkdirSync(join(host.root, '.git', 'hooks'), { recursive: true });
  for (const [script, named] of [
    [`sed -i s/Do/Undo/ ${path}\ngit add ${path}`, path],
    ['echo x > dash.txt\ngit add dash.txt', 'dash.txt'],
  ] as const) {
    writeFileSync(hook, `#!/bin/sh\n${script}\n`);
    chmodSync(hook, 0o755);
    await expectDefect(() => host.file(request()), named);
  }
});

test('a relative hooks path runs the hooks of the main checkout', async () => {
  plain(host.root, 'config', 'core.hooksPath', '.git/own-hooks');
  mkdirSync(join(host.root, '.git', 'own-hooks'));
  const hook = join(host.root, '.git', 'own-hooks', 'pre-commit');
  writeFileSync(hook, '#!/bin/sh\necho not this >&2\nexit 1\n');
  chmodSync(hook, 0o755);
  await expectDefect(() => host.file(request()), 'not this');
});

describe('a run that filed already', () => {
  const ending = (outcome: 'concluded' | 'inconclusive', reason: string) => ({
    document: inspection('run-one', { outcome, reason }),
  });
  const changes: readonly (readonly [string, () => Partial<PuniRecordFileInput>])[] = [
    ['title', () => ({ title: 'Other' })],
    ['topics', () => ({ topics: 'others' })],
    ['summary', () => ({ summary: 'Other.' })],
    ['date', () => ({ date: '2031-04-06' })],
    ['Markdown', () => ({ body: '# Other\n' })],
    ['outcome', () => ending('inconclusive', 'So.')],
    ['reason', () => ending('concluded', 'So.')],
  ];
  const isOther = (caught: unknown) =>
    caught instanceof PuniServiceCallRefused && caught.message.includes('with other content');

  test('answers its own filing, under a later backlink too', async () => {
    const candidate = await host.file(request());
    await host.publish(candidate);
    const { path } = candidate.record;
    const backlink = '\nsuperseded-by: nav/plans/2031-04-09-x.md\n---\n';
    host.pushOther({ [path]: host.held(path).replace('\n---\n', backlink) });
    expect((await host.file(request())).record).toEqual(candidate.record);
  });

  test.each(changes)('does not take one of another %s for it', async (_what, change) => {
    const first = host.requestOf(inspection('run-one'));
    await host.publish(await host.file(first));
    await rejects(host.file({ ...first, ...change() }), isOther);
  });

  test('does not take one of another acceptance for it, though a conflict drops its own', async () => {
    const claims = [host.refTo(planC)];
    const accepted = intent('run-one', host.refTo(inspected), claims);
    const first = host.requestOf(accepted);
    await host.publish(await host.file(first));
    const by = { kind: 'person', id: 'another' } as const;
    const acceptance = { kind: 'owner', digest: 'b'.repeat(64), by } as const;
    await rejects(host.file({ ...first, document: { ...accepted, acceptance } }), isOther);
    const late = host.requestOf(intent('run-two', host.refTo(inspected), claims));
    const conflict = await host.file(late);
    expect(conflict).toMatchObject({ outcome: 'conflict', inputs: [] });
    await host.publish(conflict);
    expect((await host.file(late)).record).toEqual(conflict.record);
    await rejects(host.file({ ...late, title: 'Other' }), isOther);
  });
});

test('the text of a conflict opens with that and keeps its draft and reviews', async () => {
  host.pushOther({ [planA]: `${recordText(planA)}changed\n` });
  const sections = '## Goal\n\nDo it.\n\n## Reviews\n\n- t: accept\n';
  for (const ended of ['The plan ended `accepted`.\n\nIts owner accepted it.\n\n', '']) {
    const body = `# New thing\n\n${ended}${sections}`;
    const candidate = await host.file({ ...request(), body });
    const text = plain(host.root, 'show', `${candidate.commit}:${candidate.record.path}`);
    const opening = `The plan ended \`conflict\`: ${planA} has changed. It supersedes nothing.`;
    expect(text).toContain(`\n---\n\n# New thing\n\n${opening}\n\n${sections}\n\`\`\`json`);
  }
});

test('the check blocks on the records it was made from', async () => {
  const on = (...paths: string[]) =>
    paths.map((path) => ({
      rule: 'records.fixture',
      path,
      message: 'is wrong',
      remedy: 'mend it',
    }));
  host.findings.push(...on(inspected, intended, planA, planC));
  const fromIntent = await host.check(await host.file(request()));
  expect(fromIntent.blocks).toEqual(on(intended, planA));
  const promoting = intent('run-two', host.refTo(inspected), [host.refTo(planC)]);
  const fromInspection = await host.check(await host.file(host.requestOf(promoting)));
  expect(fromInspection.blocks).toEqual(on(inspected, planC));
  const grouping = inspection('run-three', {
    groups: [{ id: 'G1', sources: [host.refTo(planC)] }],
    reconciles: [host.refTo(planA)],
    carriedFrom: host.refTo(inspected),
  });
  const ofGroups = await host.check(await host.file(host.requestOf(grouping)));
  expect(ofGroups.blocks).toEqual(on(inspected, planA, planC));
});

describe('an intent that only says it was accepted', () => {
  const path = 'nav/intents/2031-04-04-said.md';
  const said = () => intent('said', host.refTo(inspected), []);
  const ours = {
    path: 'nav/settings/intent/ours.json',
    commit: 'abc1234',
    digest: 'c'.repeat(64),
  };
  const settings = {
    source: ours.path,
    commit: ours.commit,
    digest: ours.digest,
    overrides: {},
    values: { ...intentSettings.defaults, acceptance: 'waived' },
  };
  const waived = { kind: 'waived', settings: ours, irreversible: [] } as const;
  const push = (changes: object) => {
    const text = recordText(path, { ...said(), ...changes });
    host.pushOther({ [path]: text });
    return referToRecord(path, text);
  };
  const changed = {
    'another draft': () => ({ intent: { ...said().intent, problem: 'Other.' } }),
    'no review': () => ({ reviews: [] }),
    'another reviewer': () => ({
      reviews: said().reviews.map((review) => ({ ...review, by: { kind: 'agent', id: 'x' } })),
    }),
    'a later review': () => ({
      reviews: [...said().reviews, ...said().reviews.map((r) => ({ ...r, verdict: 'reject' }))],
    }),
    'a waiver by settings that waive nothing': () => ({ acceptance: waived }),
    'an acceptance of another draft': () => ({
      acceptance: { kind: 'owner', digest: 'b'.repeat(64), by: said().reviews[0]?.by },
    }),
    ...Object.fromEntries(
      Object.entries({
        path: 'nav/settings/intent/x.json',
        commit: 'abc1235',
        digest: 'd'.repeat(64),
      }).map(([key, value]) => [
        `a waiver of another ${key}`,
        () => ({ acceptance: { ...waived, settings: { ...ours, [key]: value } }, settings }),
      ]),
    ),
    'a waiver from no file of intent': () => ({
      acceptance: waived,
      settings: { ...settings, overrides: { traceAt: 3 } },
    }),
  };

  test.each(Object.entries(changed))('by %s is not built on', async (_what, changes) => {
    const ref = push(changes());
    const refusal = `${path} was not accepted as it is: `;
    await rejects(
      host.input('intent', path),
      (caught) => caught instanceof PuniServiceCallRefused && caught.message.startsWith(refusal),
    );
    const { conflicts } = await host.file(host.requestOf(plan('run-one', ref, [])));
    expect(conflicts).toEqual([expect.stringContaining(refusal) as string]);
  });

  test('but one a committed settings file waived is, whatever else its settings hold', async () => {
    const later = { ...settings, later: 1, values: { acceptance: 'waived', later: 1 } };
    for (const held of [settings, later]) {
      const ref = push({ acceptance: waived, reviews: [], settings: held });
      expect((await host.input('intent', path)).ref).toEqual(ref);
    }
  });
});

test('an inspection filed under other settings than there are now is still built on', async () => {
  const path = 'nav/inspections/2031-04-04-other.md';
  const { acceptance, reconcile, threshold, stop, interview } = inspectSettings.defaults;
  const { impact, p } = stop.blocker;
  const own = {
    acceptance,
    reconcile,
    threshold,
    stop: { blocker: { impact, p, x: 1 } },
    interview: { mode: interview.mode },
  };
  const settings = {
    ...{ source: 'default', commit: null, digest: 'c'.repeat(64), overrides: {}, later: 1 },
    values: { ...own, later: 1 },
  };
  host.pushOther({ [path]: recordText(path, inspection('other', { settings })) });
  expect((await host.input('inspection', path)).ref.path).toBe(path);
  const wrong = { ...settings, values: { ...settings.values, threshold: 2 } };
  host.pushOther({ [path]: recordText(path, inspection('other', { settings: wrong })) });
  await rejects(host.input('inspection', path), PuniServiceCallRefused);
});

test('an inspection that only says it concluded promotes nothing', async () => {
  const path = 'nav/inspections/2031-04-04-unsure.md';
  const decision = { by: 'agent', verdict: 'proceed', reason: 'Fine.' } as const;
  for (const [changes, why] of [
    [
      { decision },
      'no question was asked, and nobody was there to say so; an agent decided, and its settings ask the owner',
    ],
    [{ settings: {} }, 'its settings are not those of an inspection'],
  ] as const) {
    host.pushOther({ [path]: recordText(path, inspection('unsure', changes)) });
    const { digest } = host.refTo(inspected);
    const filed = await host.file(host.requestOf(intent('run-one', { path, digest }, [])));
    expect(filed.conflicts).toContain(`${path} does not conclude by its evidence: ${why}`);
  }
});
