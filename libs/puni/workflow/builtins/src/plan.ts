import { CallRefused, type ServiceCall } from '@puni-monorepo/shared-service';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import {
  agentTask,
  blockTask,
  canonicalJson,
  type GraphWorkflow,
  puniChannels,
  runTask,
  sha256,
} from '@puni-monorepo/shared-workflow';
import { type } from 'arktype';
import {
  applyClaims,
  claimApplied,
  decidePoints,
  defaultSettleSettings,
  formatPoints,
  isUndone,
  needsOwner,
  ownerDecision,
  type Point,
  rankPoints,
} from '@puni-monorepo/shared-points';
import planDraft from './plan-draft.md' with { type: 'text' };
import { planCriteria } from './plan-criteria';
import planInspect from './plan-inspect.md' with { type: 'text' };
import { findingTasks, pointChannels, verifyTask } from './point-tasks';
import { stepText } from './step-text';

/** One SDK call as a workflow sees it: its bag in, its output out. */
type Call<Input, Output> = (call: ServiceCall<Input>) => Promise<{ readonly output: Output }>;

/**
 * The part of the `puni.*` SDK `plan` calls, by the shape it relies on. The app binds the
 * workflow to the real SDK, so the compiler checks that SDK has this shape.
 */
export interface PlanSdk {
  readonly navigator: {
    readonly plan: {
      readonly add: Call<
        {
          readonly title: string;
          readonly topics: string;
          readonly summary: string;
          readonly body: string;
          readonly supersedes?: string | undefined;
        },
        { readonly path: string }
      >;
    };
  };
  readonly burokrat: {
    readonly check: Call<
      { readonly repo: 'system-records' },
      { readonly summary: string; readonly findings: readonly unknown[] }
    >;
  };
}

const question = type({
  '+': 'reject',
  question: 'string > 0',
  recommendation: 'string',
  alternative: 'string',
});
const draft = type({
  '+': 'reject',
  title: 'string > 0',
  topics: 'string > 0',
  summary: 'string > 0',
  body: 'string > 0',
});

/** A round of drafting: the questions open for the owner, or the draft. */
const draftReply = type({
  '+': 'reject',
  'questions?': question.array(),
  'draft?': draft,
  'applied?': applyClaims.applied,
  'cannot?': applyClaims.cannot,
});
const answerReply = type({ '+': 'reject', answers: 'string[]' });
const acceptReply = type({
  '+': 'reject',
  verdict: "'accept' | 'change' | 'abandon'",
  'digest?': 'string',
  'feedback?': 'string',
  'decisions?': ownerDecision.array(),
});

/** A channel holding the last value written to it, `undefined` until then. */
const latest = <Value>() =>
  Annotation<Value | undefined>({ reducer: (_, next) => next, default: () => undefined });

/** `plan`'s state: puni's channels, the stress test's points and settings, the owner's verdict, the owner's questions and answers, the draft and what it was sent back for, the filed record and the check's summary. */
const PlanState = Annotation.Root({
  ...puniChannels,
  ...pointChannels,
  stress: latest<'on' | 'off'>(),
  resolve: latest<'mixed' | 'owner'>(),
  verdict: latest<'accept' | 'change' | 'abandon'>(),
  questions: latest<readonly (typeof question.infer)[]>(),
  answers: Annotation<readonly { readonly question: string; readonly answer: string }[]>({
    reducer: (current, added) => [...current, ...added],
    default: () => [],
  }),
  proposal: latest<typeof draft.infer>(),
  feedback: latest<string>(),
  filed: latest<{ readonly path: string }>(),
  checkSummary: latest<string>(),
});
type Shape = typeof PlanState.State;
type Update = Partial<Shape>;

/** Why `proposal` is not a plan of the form the draft step asks for, or `undefined` when it is. */
function formProblem({ title, body }: typeof draft.infer): string | undefined {
  const lines = body.split('\n');
  if (lines[0] !== `# ${title}`) return `the body does not start with the line "# ${title}"`;
  const missing = ['## Goal', '## Work'].find((heading) => !lines.includes(heading));
  if (missing !== undefined) return `the body has no heading "${missing}"`;
  return lines.some((line) => /^#+\s+Stress test\s*$/iu.test(line))
    ? 'puni writes the heading "Stress test"; leave it out of the body'
    : undefined;
}

/** The most discovery runs a stress test makes, and the most changes it makes before its owner is asked. */
const stressRuns = 3;
const stressRounds = 2;

const digestOf = (value: unknown): string => sha256(canonicalJson(value));
const draftDigest = ({ proposal }: Pick<Shape, 'proposal'>): string => digestOf(proposal ?? null);

/** The points waiting for the owner, and the decided changes the draft was not seen to hold. */
function unresolved(points: readonly Point[], digest: string): readonly Point[] {
  return points.filter((point) => needsOwner(point) || isUndone(point, digest));
}

/** The plan's body as it is filed: the draft's, then what its stress test found and how each point was resolved. */
function filedBody({ proposal, stress, points }: Shape): string {
  const body = (proposal?.body ?? '').trimEnd();
  const test = stress === 'off' ? 'Off.' : formatPoints(points);
  return `${body}\n\n## Stress test\n\n${test}\n`;
}

/**
 * `plan`: drafts a plan with the owner and files it. The `draft` agent task inspects the
 * repository and answers questions, which the owner answers in `answer`, or a draft. Unless the
 * input `stress` is `off`, the first draft is stress-tested: points are found, scored and settled,
 * as `findingTasks` says, `draft` makes the decided changes and `verify` looks for them. The owner
 * reads the draft with its points in `accept`, where they decide points, ask for changes, abandon
 * the plan or accept it; it is accepted only with every point resolved and every decided change
 * seen in the draft. Feedback goes back to `draft`, as does the reason a filing was refused. The accepted draft is filed in the records repository, which is then checked, a check
 * with findings blocking the run until they are fixed.
 */
export const plan: GraphWorkflow<PlanSdk> = {
  name: 'plan',
  description: 'Draft a plan with the owner, and file it once they accept it.',
  inputs: {
    goal: { description: 'What the plan is for, with the artifacts it names.' },
    supersedes: {
      description: 'The records-repository path of the filed plan this one replaces.',
      optional: true,
    },
    stress: {
      description: 'on (the default) or off: whether the draft is stress-tested.',
      optional: true,
    },
    resolve: {
      description:
        'mixed (the default): the rules settle small and safe points; or owner: only the owner does.',
      optional: true,
    },
  },
  build: (puni) => {
    const subject = ({ puniInputs, proposal }: Shape) => ({
      goal: puniInputs['goal'],
      draft: proposal,
    });
    const tasks = findingTasks<Shape>({
      subject,
      criteria: () => planCriteria,
      maxRuns: () => stressRuns,
      none: 'accept',
      settings: ({ resolve = 'mixed' }) => ({ ...defaultSettleSettings, resolve }),
    });
    return new StateGraph(PlanState)
      .addNode(
        ...runTask<Shape, Update>('settings', {
          run: ({ puniInputs }) => {
            const { stress = 'on', resolve = 'mixed' } = puniInputs;
            if (stress !== 'on' && stress !== 'off') {
              throw new Error(`the input stress is ${stress}, which is neither on nor off`);
            }
            if (resolve !== 'mixed' && resolve !== 'owner') {
              throw new Error(`the input resolve is ${resolve}, which is neither mixed nor owner`);
            }
            return Promise.resolve({ stress, resolve });
          },
        }),
      )
      .addNode(
        ...agentTask<Shape, Update, typeof draftReply>('draft', {
          instructions: `${stepText(planInspect)}\n${stepText(planDraft)}`,
          input: ({ puniInputs, answers, proposal, feedback, points }) => ({
            goal: puniInputs['goal'],
            ...(puniInputs['supersedes'] === undefined
              ? {}
              : { supersedes: puniInputs['supersedes'] }),
            answers,
            ...(proposal === undefined ? {} : { draft: proposal }),
            ...(feedback === undefined ? {} : { feedback }),
            ...(proposal === undefined || points.length === 0
              ? {}
              : { changes: points.filter((point) => isUndone(point, draftDigest({ proposal }))) }),
          }),
          reply: {
            schema: draftReply,
            judge: (reply, { proposal, points, passes }) => {
              const questions = reply.questions ?? [];
              if (questions.length > 0 === (reply.draft !== undefined)) {
                return Promise.resolve({
                  kind: 'refused',
                  reason: 'the reply must hold either questions or a draft',
                });
              }
              if (reply.draft === undefined) {
                return Promise.resolve({ kind: 'accepted', update: { questions } });
              }
              const reason = formProblem(reply.draft);
              if (reason !== undefined) return Promise.resolve({ kind: 'refused', reason });
              const before = draftDigest({ proposal });
              const { applied = [], cannot = [] } = reply;
              const claimed = claimApplied(points, before, { applied, cannot });
              if (claimed.problem !== undefined) {
                return Promise.resolve({ kind: 'refused', reason: claimed.problem });
              }
              const isPass = points.some((point) => isUndone(point, before));
              return Promise.resolve({
                kind: 'accepted',
                update: {
                  questions: [],
                  proposal: reply.draft,
                  points: claimed.value,
                  passes: isPass ? passes + 1 : passes,
                },
              });
            },
          },
          then: {
            targets: ['answer', 'find', 'verify', 'accept'],
            route: ({ proposal, points = [] }, { stress, added }) => {
              if (proposal === undefined) return 'answer';
              if (stress === 'on' && added.length === 0) return 'find';
              const digest = draftDigest({ proposal });
              return points.some((point) => isUndone(point, digest)) ? 'verify' : 'accept';
            },
          },
        }),
      )
      .addNode(
        ...agentTask<Shape, Update, typeof answerReply>('answer', {
          performer: 'person',
          instructions:
            'Answer each question about the plan, in order. Each comes with a recommended answer.',
          input: ({ questions }) => ({ questions }),
          reply: {
            schema: answerReply,
            judge: ({ answers }, { questions = [] }) =>
              Promise.resolve(
                answers.length === questions.length
                  ? {
                      kind: 'accepted',
                      update: {
                        answers: questions.map((asked, index) => ({
                          question: asked.question,
                          answer: answers[index] ?? '',
                        })),
                      },
                    }
                  : {
                      kind: 'refused',
                      reason: `there are ${String(questions.length)} questions and ${String(answers.length)} answers`,
                    },
              ),
          },
          then: 'draft',
        }),
      )
      .addNode(
        ...agentTask<Shape, Update, typeof acceptReply>('accept', {
          performer: 'person',
          instructions:
            'Read the draft with its assumptions, its open questions and the points of its stress test, those that need you first. Decide any point: choose an option, give another answer, dismiss it or defer it, each with a reason. Then change (with decisions, feedback or both), accept (naming the digest, once nothing is left open) or abandon.',
          input: (state) => ({
            draft: state.proposal,
            stress: state.stress,
            digest: digestOf([state.proposal, state.points]),
            needsYou: rankPoints(unresolved(state.points, draftDigest(state))),
            resolved: rankPoints(
              state.points.filter(
                (point) => !unresolved(state.points, draftDigest(state)).includes(point),
              ),
            ),
          }),
          reply: {
            schema: acceptReply,
            judge: ({ verdict, digest, feedback = '', decisions = [] }, state) => {
              const refuse = (reason: string) =>
                Promise.resolve({ kind: 'refused' as const, reason });
              if (verdict === 'abandon') {
                return Promise.resolve({ kind: 'accepted', update: { verdict } });
              }
              if (verdict === 'accept') {
                if (decisions.length > 0 || feedback.trim() !== '') {
                  return refuse(
                    'a draft accepted takes no decisions or feedback; send change first',
                  );
                }
                if (digest !== digestOf([state.proposal, state.points])) {
                  return refuse('the digest is not the one of the draft and points shown');
                }
                const open = unresolved(state.points, draftDigest(state));
                if (open.length > 0) {
                  return refuse(
                    `these points are not resolved and done: ${open.map(({ id }) => id).join(', ')}`,
                  );
                }
                return Promise.resolve({
                  kind: 'accepted',
                  update: { verdict, feedback: undefined },
                });
              }
              if (decisions.length === 0 && feedback.trim() === '') {
                return refuse('a draft sent back needs decisions or feedback');
              }
              const decided = decidePoints(state.points, decisions);
              if (decided.problem !== undefined) return refuse(decided.problem);
              return Promise.resolve({
                kind: 'accepted',
                update: {
                  verdict,
                  points: decided.value,
                  passes: 0,
                  feedback: feedback.trim() === '' ? undefined : feedback,
                },
              });
            },
          },
          then: {
            targets: ['file', 'draft', 'accept', END],
            route: ({ verdict, feedback, points = [] }, state) => {
              if (verdict === 'abandon') return END;
              if (verdict === 'accept') return 'file';
              const digest = draftDigest(state);
              return feedback !== undefined || points.some((point) => isUndone(point, digest))
                ? 'draft'
                : 'accept';
            },
          },
        }),
      )
      .addNode(...tasks.find)
      .addNode(...tasks.merge)
      .addNode(...tasks.score)
      .addNode(...tasks.settle)
      .addNode(
        ...verifyTask<Shape>({
          subject,
          criteria: () => planCriteria,
          digest: draftDigest,
          rounds: stressRounds,
          redo: 'draft',
          done: 'accept',
        }),
      )
      .addNode(
        ...runTask<Shape, Update>('file', {
          run: async (state, env) => {
            const { puniInputs, proposal } = state;
            if (proposal === undefined) throw new Error('the plan was accepted without a draft');
            try {
              const { output } = await puni.navigator.plan.add({
                input: {
                  ...proposal,
                  body: filedBody(state),
                  supersedes: puniInputs['supersedes'],
                },
                env,
              });
              return { filed: output };
            } catch (cause) {
              if (cause instanceof CallRefused) {
                return { feedback: `the plan could not be filed: ${cause.message}` };
              }
              throw cause;
            }
          },
        }),
      )
      .addNode(
        ...runTask<Shape, Update>('check', {
          run: async (_state, env) => {
            const { output } = await puni.burokrat.check({
              input: { repo: 'system-records' },
              env,
            });
            if (output.findings.length > 0) {
              blockTask(
                `the records check found findings: ${output.summary}, ${String(output.findings.length)} findings`,
              );
            }
            return { checkSummary: output.summary };
          },
        }),
      )
      .addEdge(START, 'settings')
      .addEdge('settings', 'draft')
      .addConditionalEdges(
        'settle',
        (state) =>
          state.points.some((point) => isUndone(point, draftDigest(state))) ? 'draft' : 'accept',
        ['draft', 'accept'],
      )
      .addConditionalEdges('file', ({ filed }) => (filed === undefined ? 'draft' : 'check'), [
        'draft',
        'check',
      ])
      .addEdge('check', END);
  },
};
