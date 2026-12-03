import { startInspection } from '@puni-monorepo/shared-inspection';
import type { IntentDraftReply } from '@puni-monorepo/shared-intent';
import { inspectSettings } from '@puni-monorepo/shared-planning';
import { type InspectionDocument, referToRecord } from '@puni-monorepo/shared-records';
import type { ScratchDirectoryOwner } from '@puni-monorepo/shared-testing';
import {
  type AgentAnswers,
  type Answered,
  buildInspectTemplate,
  legacy,
  openInspect,
  planA,
  planB,
  ticketOf,
} from './inspect.test-host';

const at = '2031-04-02T06:07:08.000Z';
const hash = 'a'.repeat(64);
const pathOf = (name: string) => `nav/inspections/2031-04-02-${name}.md`;

/** The inspection that is concluded, whose group G1 holds the plan a and G2 the plan b. */
export const inspected = pathOf('grouped');
/** One that groups no plans. */
export const ungrouped = pathOf('ungrouped');
/** One that says it is concluded, and asked nobody anything. */
export const undecided = pathOf('undecided');
/** One that {@link inspected} supersedes. */
export const superseded = pathOf('old');
/** Settings that waive the review. */
export const unattended = 'puni-planning/intent/unattended.json';

const { document: empty } = startInspection({
  revision: 1,
  run: { id: 'run-fixture', startedAt: at },
  goal: 'Serve tea.',
  commit: 'abc1234',
  tree: hash,
  settings: {
    source: 'default',
    commit: null,
    digest: hash,
    overrides: {},
    values: inspectSettings.defaults,
  },
  supersedes: [],
  reconciles: [],
});

/** The text of the inspection record at `path`, with one question its owner answered. */
function recordOf(path: string, changes: Partial<InspectionDocument>, extra = ''): string {
  const stamp = 'S1';
  const document: InspectionDocument = {
    ...empty,
    questions: [
      {
        id: 'Q1',
        text: 'Which tea?',
        facts: [],
        assumes: [],
        options: [{ id: 'Q1.a', text: 'Serve green.', consequences: 'Then green.' }],
        impact: 8,
        version: 2,
        status: 'answered',
        answer: 'one',
        origin: 'round',
        history: [],
      },
    ],
    answers: [
      {
        id: 'one',
        ticket: 1,
        question: 'Q1',
        version: 2,
        choice: 'Q1.a',
        other: null,
        applied: true,
        by: { kind: 'person', id: 'owner' },
        at,
        stamp,
      },
    ],
    reassessments: [{ covers: ['one'], revisions: [], dropped: [], changes: [], stamp }],
    tickets: [{ number: 1, at, seed: 0, shown: [] }],
    direction: 'Serve green.',
    decision: { by: 'owner', verdict: 'proceed', reason: 'Enough said.', ticket: 1 },
    outcome: 'concluded',
    ...changes,
  };
  const json = JSON.stringify(document, null, 2);
  return `---\npuni-doc-type: record\nkind: inspection\ntitle: Which tea\ndate: 2031-04-02\ncommit: abc1234\ntopics: tea\nsummary: Tea is served.\n${extra}---\n\n# Which tea\n\n\`\`\`json puni-data\n${json}\n\`\`\`\n`;
}

/** A decision of an agent, which is none where no question was asked. */
const undecidedBy = {
  questions: [],
  decision: { by: 'agent', verdict: 'proceed', reason: 'Nothing to ask.' },
} as const;

/** The pair of `inspect`, with the inspections above, {@link unattended} and the `extra` files. */
export function buildIntentTemplate(
  scratch: ScratchDirectoryOwner,
  extra: Parameters<typeof buildInspectTemplate>[2] = {},
): string {
  const old = recordOf(superseded, {}, `superseded-by: ${inspected}\n`);
  const groups = [planA, planB].map((path, index) => ({
    id: `G${String(index + 1)}`,
    sources: [referToRecord(path, legacy(path))],
  }));
  const supersedes = [referToRecord(superseded, old)];
  return buildInspectTemplate(scratch, 6, {
    state: { [unattended]: JSON.stringify({ acceptance: 'waived' }), ...extra.state },
    records: {
      [superseded]: old,
      [inspected]: recordOf(inspected, { groups, supersedes }, `supersedes: ${superseded}\n`),
      [ungrouped]: recordOf(ungrouped, {}),
      [undecided]: recordOf(undecided, undecidedBy),
      ...extra.records,
    },
  });
}

/** A copy of `template`, as `openInspect` gives it, that runs `intent`. */
export function openIntent(
  scratch: ScratchDirectoryOwner,
  template: string,
  answers: AgentAnswers = {},
  check?: true,
) {
  return openInspect(scratch, template, answers, {
    workflow: 'intent',
    ...(check === undefined ? {} : { check }),
  });
}

/** The inputs of a run on the first group. */
export const inputs = { inspection: inspected, group: 'G1' };

/** A draft that passes every check, over any changes. */
export const draft = (over: Partial<IntentDraftReply> = {}): IntentDraftReply => ({
  record: { title: 'Serve green tea', topics: 'tea', summary: 'Green tea is served.' },
  problem: 'There is no tea.',
  outcome: 'There is tea.',
  requirements: [
    {
      id: 'R1',
      statement: 'Tea is green.',
      priority: 'must',
      change: 'add',
      affects: ['README.md'],
      scenarios: [{ given: 'a cup', when: 'it is filled', then: 'it is green' }],
      traces: [{ kind: 'question', id: 'Q1' }],
    },
  ],
  nonGoals: [],
  constraints: [],
  design: {
    overview: 'Boil water.',
    components: [],
    interfaces: [],
    decisions: [
      {
        id: 'D1',
        choice: 'Use a kettle.',
        because: 'It boils.',
        rejected: [],
        reversible: false,
        traces: [{ kind: 'goal' }],
      },
    ],
  },
  risks: [],
  assumptions: [],
  ...over,
});

/** A review of the draft the ticket of `answered` shows. */
export function reviewing(
  answered: Answered,
  verdict: 'accept' | 'revise' | 'reject' | 'abandon',
  notes?: string,
) {
  const { task, input } = ticketOf(answered);
  if (task !== 'review') throw new Error(`the run is at ${task}`);
  return { digest: input['digest'], verdict, ...(notes === undefined ? {} : { notes }) };
}
