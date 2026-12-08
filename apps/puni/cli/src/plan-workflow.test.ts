import { afterEach, beforeAll, describe, expect, setSystemTime, test } from 'bun:test';
import { recordNameOf } from '@puni-monorepo/shared-checkout';
import {
  removeScratchDirectoriesAfterAll,
  removeScratchDirectoriesAfterEach,
} from '@puni-monorepo/shared-testing';
import {
  type PuniTestWorkflowAnswer,
  publishedOf,
  seedAt,
  ticketOf,
} from './governed-pair.test-host';
import {
  applied,
  buildPlanTemplate,
  candidate,
  check,
  decide,
  delegated,
  draft,
  fullDesign,
  openPlan,
  planPin,
  score,
  smallDraft,
  verdictOn,
  waived,
} from './plan.test-host';
import { callerIsAPerson } from './in-process.test-host';

callerIsAPerson();
const templates = removeScratchDirectoriesAfterAll();
const scratch = removeScratchDirectoriesAfterEach();
let template = '';

beforeAll(() => {
  template = buildPlanTemplate(templates);
});

const goal = { goal: 'Serve tea.' };
const facts = ['The shop sells no tea: README.md says so.'];

/** A run of `plan` and a helper that submits a reply and expects the next ticket to be of `task`. */
function opened() {
  const host = openPlan(scratch, template);
  const reach = async (
    answered: Promise<PuniTestWorkflowAnswer> | PuniTestWorkflowAnswer,
    task: string,
  ) => {
    const given = await answered;
    expect(ticketOf(given).task).toBe(task);
    return given;
  };
  const go = (task: string, reply: unknown, next: string) => reach(host.submit(task, reply), next);
  return { host, reach, go };
}

/** The nodes of the stamps the record at `path` keeps, in order. */
const nodesOf = (stored: Record<string, unknown>) =>
  (stored['rounds'] as { node: string }[]).map(({ node }) => node);

describe('[p10] plan, by size', () => {
  test('small: one round of asking, a design of one line, no stress review', async () => {
    const { host, reach, go } = opened();
    await reach(host.start(goal), 'explore');
    const points = [candidate('Which cup?'), candidate('Which pot?')];
    await go('explore', { facts, points }, 'score');
    const tied = [score('f-1', 50, [50, 50]), score('f-2', 40, [50, 50])];
    const asked = await go('score', { scores: tied }, 'ask');
    expect(ticketOf(asked).input).toMatchObject({
      size: 'small',
      round: 1,
      rounds: 1,
      needsYou: [{ id: 'f-1' }, { id: 'f-2' }],
    });
    const drafting = await go(
      'ask',
      { decisions: [decide('f-1', 'chosen', { option: 'b' })] },
      'draft',
    );
    expect(ticketOf(drafting).input).toMatchObject({ size: 'small', designOnly: false });
    const shown = await go('draft', { draft: smallDraft() }, 'review');
    expect(ticketOf(shown).input).toMatchObject({ size: 'small', needsYou: [{ id: 'f-2' }] });
    const early = await host.submit('review', verdictOn(shown, 'accept'));
    expect(early).toMatchObject({
      refused: { reason: 'these points are not resolved and done: f-2' },
    });
    const decisions = [decide('f-2', 'dismissed')];
    const again = await go('review', verdictOn(shown, 'revise', { decisions }), 'review');
    const done = await host.submit('review', verdictOn(again, 'accept'));
    const { path } = publishedOf(done);
    const stored = host.recorded(path);
    expect(stored).toMatchObject({
      schema: 'puni.plan/7',
      run: {
        workflow: 'plan',
        definitionDigest: expect.stringMatching(/^[0-9a-f]{64}$/u) as string,
      },
      size: 'small',
      outcome: 'accepted',
      acceptance: { kind: 'owner' },
      plan: { design: { overview: 'A pot serves tea.', requirements: [] } },
    });
    expect(nodesOf(stored)).toEqual(['explore', 'score', 'ask', 'draft', 'review', 'review']);
    expect(host.held(path)).toContain('## Design\n\nA pot serves tea.');
  });

  test('normal: a design with a requirement and a component, and one stress review whose points are kept', async () => {
    const { host, reach, go } = opened();
    await reach(host.start(goal), 'explore');
    await go('explore', { facts, points: [candidate('Which cup?')] }, 'score');
    const asked = await go('score', { scores: [score('f-1', 70, [60, 40])] }, 'ask');
    expect(ticketOf(asked).input).toMatchObject({ size: 'normal', rounds: 3 });
    const chosen = [decide('f-1', 'chosen', { option: 'a' })];
    const drafting = await go('ask', { decisions: chosen }, 'draft');
    expect(ticketOf(drafting).input).toMatchObject({ changes: [{ id: 'f-1' }] });
    const thin = await host.submit('draft', { draft: smallDraft(), ...applied() });
    expect(thin).toMatchObject({
      refused: { reason: 'a normal plan needs a design with a requirement and a component' },
    });
    const verifying = await go('draft', { draft: draft(), ...applied() }, 'verify');
    const stress = await go('verify', check(verifying, true), 'stress');
    expect(ticketOf(stress).input).toMatchObject({ run: 1, subject: { goal: 'Serve tea.' } });
    const found = {
      run: 1,
      candidates: [{ ...candidate('No saucer'), kind: 'bug', evidence: ['README.md'] }],
    };
    await go('stress', found, 'score');
    const shown = await go('score', { scores: [score('f-2', 20)] }, 'review');
    expect(ticketOf(shown).input).toMatchObject({
      size: 'normal',
      needsYou: [],
      resolved: [{ id: 'f-1' }, { id: 'f-2', resolution: { outcome: 'noted', by: 'rule' } }],
    });
    const { path } = publishedOf(await host.submit('review', verdictOn(shown, 'accept')));
    const stored = host.recorded(path);
    expect(stored).toMatchObject({
      size: 'normal',
      points: [
        { id: 'f-1', verification: { holds: true } },
        { id: 'f-2', title: 'No saucer' },
      ],
    });
    expect(nodesOf(stored)).toEqual([
      ...['explore', 'score', 'ask', 'draft', 'verify', 'stress', 'score', 'review'],
    ]);
  });

  test('risky: the owner approves the design before its tasks are drafted, and again when it changes', async () => {
    const { host, reach, go } = opened();
    await reach(host.start({ ...goal, size: 'small' }), 'explore');
    await go('explore', { facts, points: [candidate('Which kettle?')] }, 'score');
    const asked = await go('score', { scores: [score('f-1', 90, [50, 50])] }, 'ask');
    expect(ticketOf(asked).input).toMatchObject({ size: 'risky' });
    const small = { decisions: [decide('f-1', 'chosen', { option: 'b' })], size: 'small' };
    const drafting = await go('ask', small, 'draft');
    expect(ticketOf(drafting).input).toMatchObject({ size: 'risky', designOnly: true });
    const early = await host.submit('draft', { draft: draft() });
    expect(early).toMatchObject({
      refused: {
        reason:
          'a risky plan drafts its design alone first; its tasks follow once its owner approves it',
      },
    });
    const designing = await go('draft', { draft: draft({ workItems: [] }) }, 'design');
    expect(ticketOf(designing).input).toMatchObject({
      risky: ['f-1: impact 90% and no recommendation'],
      design: fullDesign,
    });
    const tasks = await go('design', verdictOn(designing, 'approve'), 'draft');
    expect(ticketOf(tasks).input).toMatchObject({ designOnly: false });
    await go('draft', { draft: draft() }, 'stress');
    const shown = await go('stress', { run: 1, candidates: [] }, 'review');
    const notes = 'Say that the pot is warmed first.';
    await go('review', verdictOn(shown, 'revise', { notes }), 'draft');
    const warmed = { ...fullDesign, overview: 'A warmed pot serves tea.' };
    const again = await go('draft', { draft: draft({ design: warmed }) }, 'design');
    await go('design', verdictOn(again, 'approve'), 'review');
    const kept = await host.next();
    expect(ticketOf(kept).task).toBe('review');
    const { path } = publishedOf(await host.submit('review', verdictOn(kept, 'accept')));
    expect(host.recorded(path)).toMatchObject({ size: 'risky', plan: { design: warmed } });
  });

  test('a waiver files a plan that is not risky without its owner, but never a risky one', async () => {
    const small = opened();
    await small.reach(small.host.start({ ...goal, 'settings-preset': waived }), 'explore');
    await small.go('explore', { facts, points: [] }, 'draft');
    const filed = await small.host.submit('draft', { draft: smallDraft() });
    expect(small.host.recorded(publishedOf(filed).path)).toMatchObject({
      size: 'small',
      acceptance: { kind: 'waived', settings: { path: waived } },
    });
    const risky = opened();
    await risky.reach(risky.host.start({ ...goal, 'settings-preset': waived }), 'explore');
    const lasting = [candidate('Drop the old menu?', false)];
    await risky.go('explore', { facts, points: lasting }, 'score');
    const scored = await risky.go('score', { scores: [score('f-1', 50)] }, 'draft');
    expect(ticketOf(scored).input).toMatchObject({ size: 'risky', designOnly: true });
  });
});

describe('[p20] plan, left to itself', () => {
  test('a delegated run goes from its goal to review with nobody asked, and files once its owner accepts', async () => {
    const { host, reach, go } = opened();
    await reach(host.start({ ...goal, 'settings-preset': delegated }), 'explore');
    const cup = {
      ...candidate('Which cup?'),
      relations: [{ kind: 'assumes', to: 'f-2', option: 'b', why: 'A pot pours into it.' }],
    };
    const points = [cup, candidate('Which pot?')];
    await go('explore', { facts, points }, 'score');
    const scores = [score('f-1', 50, [50, 50]), score('f-2', 50, [40, 60])];
    await go('score', { scores }, 'draft');
    const shown = await go('draft', { draft: smallDraft() }, 'review');
    expect(ticketOf(shown).input).toMatchObject({
      budgetSpent: false,
      decidedForYou: ['f-1', 'f-2'],
      needsYou: [],
      toLookAtAgain: [],
    });
    const { path } = publishedOf(await host.submit('review', verdictOn(shown, 'accept')));
    const stored = host.recorded(path);
    expect(stored).toMatchObject({
      schema: 'puni.plan/7',
      acceptance: { kind: 'owner' },
      points: [
        {
          id: 'f-1',
          relations: [{ kind: 'assumes', to: 'f-2', option: 'b' }],
          resolution: { outcome: 'deferred', by: 'delegate' },
        },
        { id: 'f-2', resolution: { outcome: 'chosen', option: 'b', by: 'delegate' } },
      ],
    });
    expect(nodesOf(stored)).toEqual(['explore', 'score', 'draft', 'review']);
    expect(host.held(path)).toContain('## Decision graph');
  });
});

describe('[p20] plan, as its draft goes', () => {
  test('a late choice that makes a normal plan risky sends it back for design approval', async () => {
    const { host, reach, go } = opened();
    await reach(host.start({ ...goal, size: 'normal' }), 'explore');
    await go('explore', { facts, points: [] }, 'draft');
    const choices = [candidate('Serve it at the door?')];
    await go('draft', { draft: draft(), choices }, 'score');
    const asked = await go('score', { scores: [score('f-1', 80, [50, 50])] }, 'ask');
    expect(ticketOf(asked).input).toMatchObject({ size: 'risky', needsYou: [{ id: 'f-1' }] });
    const decisions = [decide('f-1', 'chosen', { option: 'b' })];
    const designing = await go('ask', { decisions }, 'design');
    const approved = await go('design', verdictOn(designing, 'approve'), 'stress');
    expect(ticketOf(approved).input).toMatchObject({
      subject: { draft: { goal: 'Tea is served.' } },
    });
  });

  test('a chosen change not seen in the text is made again, then refused at review', async () => {
    const { host, reach, go } = opened();
    await reach(host.start({ ...goal, size: 'normal' }), 'explore');
    await go('explore', { facts, points: [candidate('Which cup?')] }, 'score');
    await go('score', { scores: [score('f-1', 50)] }, 'draft');
    const first = await go('draft', { draft: draft(), ...applied() }, 'verify');
    const redo = await go('verify', check(first, false), 'draft');
    expect(ticketOf(redo).input).toMatchObject({ changes: [{ id: 'f-1' }] });
    const second = await go('draft', { draft: draft(), ...applied() }, 'verify');
    await go('verify', check(second, false), 'stress');
    const shown = await go('stress', { run: 1, candidates: [] }, 'review');
    expect(ticketOf(shown).input).toMatchObject({
      needsYou: [{ id: 'f-1', verification: { holds: false } }],
    });
    const refused = await host.submit('review', verdictOn(shown, 'accept'));
    expect(refused).toMatchObject({
      refused: { reason: 'these points are not resolved and done: f-1' },
    });
  });
});

describe('[p20] plan, abandoned', () => {
  test('a draft abandoned with a point open is filed without its draft, and passes the closing check', async () => {
    const { host, reach, go } = opened();
    await reach(host.start(goal), 'explore');
    const points = [candidate('Which cup?'), candidate('Which pot?')];
    await go('explore', { facts, points }, 'score');
    const tied = [score('f-1', 50, [50, 50]), score('f-2', 40, [50, 50])];
    await go('score', { scores: tied }, 'ask');
    const decisions = [decide('f-1', 'chosen', { option: 'b' })];
    await go('ask', { decisions }, 'draft');
    const shown = await go('draft', { draft: smallDraft() }, 'review');
    expect(ticketOf(shown).input).toMatchObject({ needsYou: [{ id: 'f-2' }] });
    const notes = 'The shop will not sell tea after all.';
    const { path } = publishedOf(
      await host.submit('review', verdictOn(shown, 'abandon', { notes })),
    );
    const stored = host.recorded(path);
    expect(stored).toMatchObject({ outcome: 'abandoned', reason: notes });
    expect(stored).not.toHaveProperty('plan');
    const [, open] = stored['points'] as { readonly id: string; readonly resolution?: object }[];
    expect(open).toMatchObject({ id: 'f-2' });
    expect(open?.resolution).toBeUndefined();
  });
});

describe('[p20] plan, performed', () => {
  test('another model scores the points: one that wrote them is refused, and the round is handed out', async () => {
    const answers = {
      explore: [{ facts, points: [candidate('Which cup?')] }],
      score: [{ scores: [score('f-1', 50, [50, 50])] }],
    };
    const two = openPlan(scratch, template, answers);
    const asked = await two.start(goal, '--profile', 'asking');
    expect(ticketOf(asked)).toMatchObject({ task: 'ask', input: { needsYou: [{ id: 'f-1' }] } });
    const one = openPlan(scratch, template, answers, true);
    const handed = await one.start(goal, '--profile', 'asking');
    expect(ticketOf(handed)).toMatchObject({
      task: 'score',
      refusal: 'm-ask wrote what it would score; let another model score it',
    });
  });
});

describe('[p20] plan, resumed', () => {
  test('from each step that waits for a person, and after a process died at review', async () => {
    const { host, reach, go } = opened();
    const resumed = async (answered: PuniTestWorkflowAnswer) => {
      expect(ticketOf(await host.next())).toEqual(ticketOf(answered));
      return answered;
    };
    await reach(host.start(goal), 'explore');
    await go('explore', { facts, points: [candidate('Which kettle?')] }, 'score');
    const asked = await resumed(await go('score', { scores: [score('f-1', 90, [50, 50])] }, 'ask'));
    const decisions = [decide('f-1', 'chosen', { option: 'b' })];
    await go('ask', { decisions }, 'draft');
    const designing = await resumed(
      await go('draft', { draft: draft({ workItems: [] }) }, 'design'),
    );
    expect(ticketOf(asked).task).toBe('ask');
    await go('design', verdictOn(designing, 'approve'), 'draft');
    await go('draft', { draft: draft() }, 'stress');
    const shown = await resumed(await go('stress', { run: 1, candidates: [] }, 'review'));
    await host.submitAndDie('review', verdictOn(shown, 'accept'));
    const { path } = publishedOf(await host.next());
    expect(host.recorded(path)).toMatchObject({ outcome: 'accepted', size: 'risky' });
  });
});

describe('[p20] plan, over what it replaces and how it is set', () => {
  afterEach(() => {
    setSystemTime();
  });

  test('supersedes the current plans it names, refuses a draft that does not say what became of them, and a path that is none', async () => {
    // The seeds were completed on 2031-04-01, so the plans that replace them are filed after.
    setSystemTime(new Date('2031-04-02T10:00:00Z'));
    const { host, reach, go } = opened();
    const [planA, planB] = [seedAt('planA', planPin), seedAt('planB', planPin)];
    const [nameA, nameB] = [recordNameOf(planA), recordNameOf(planB)];
    await reach(host.start({ ...goal, supersedes: `${planA},${planB}` }), 'explore');
    const drafting = await go('explore', { facts, points: [] }, 'draft');
    expect(ticketOf(drafting).input).toMatchObject({
      replaces: [{ path: nameA }, { path: nameB }],
    });
    const silent = await host.submit('draft', { draft: smallDraft() });
    expect(JSON.stringify(silent)).toContain(
      `nothing says what became of the work of ${nameA}, which the plan replaces`,
    );
    const dispositions = [nameA, nameB].map((name) => ({
      from: { ref: { path: name, digest: 'a'.repeat(64) } },
      ...{ outcome: 'dropped', items: [], reason: 'Tea replaces it.' },
    }));
    const shown = await go('draft', { draft: { ...smallDraft(), dispositions } }, 'review');
    const { path } = publishedOf(await host.submit('review', verdictOn(shown, 'accept')));
    expect(host.recorded(path)).toMatchObject({ replaces: [{ path: nameA }, { path: nameB }] });
    expect(host.held(path)).toContain(`\nsupersedes: ${nameA}, ${nameB}\n`);
    for (const old of [planA, planB]) {
      expect(host.held(old)).toContain(`\nsuperseded-by: ${recordNameOf(path)}\n`);
    }
    const none = 'nav/plans/2031-04-01-none.md';
    const refused = await opened().host.start({ ...goal, supersedes: none });
    expect(JSON.stringify(refused)).toContain(`${none} is not a current plan`);
  });

  test('refuses the settings stress.enabled and stress.runs, which it does not use', async () => {
    for (const [set, name] of [
      ['{"stress":{"enabled":false}}', 'stress.enabled'],
      ['{"stress":{"runs":1}}', 'stress.runs'],
    ] as const) {
      const refused = await opened().host.start({ ...goal, 'settings-override': set });
      expect(JSON.stringify(refused)).toContain(`the setting ${name} is not used by plan`);
    }
  });
});
