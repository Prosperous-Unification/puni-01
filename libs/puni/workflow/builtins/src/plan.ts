import { CallRefused, type ServiceCall } from '@puni-monorepo/shared-service';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import {
  agentTask,
  blockTask,
  type GraphWorkflow,
  puniChannels,
  runTask,
} from '@puni-monorepo/shared-workflow';
import { type } from 'arktype';
import planDraft from './plan-draft.md' with { type: 'text' };
import planInspect from './plan-inspect.md' with { type: 'text' };
import { stepText } from './step-text';
import planStressTestStep from './plan-stress-test.md' with { type: 'text' };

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
const draftReply = type({ '+': 'reject', 'questions?': question.array(), 'draft?': draft });
const answerReply = type({ '+': 'reject', answers: 'string[]' });
const acceptReply = type({ '+': 'reject', accepted: 'boolean', 'feedback?': 'string' });
const stressReply = type({ '+': 'reject', report: 'string > 0' });

/** A channel holding the last value written to it, `undefined` until then. */
const latest = <Value>() =>
  Annotation<Value | undefined>({ reducer: (_, next) => next, default: () => undefined });

/** `plan`'s state: puni's channels, the owner's questions and answers, the draft and what it was sent back for, the filed record and the check's summary. */
const PlanState = Annotation.Root({
  ...puniChannels,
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
type Update = typeof PlanState.Update;

/** Why `proposal` is not a plan of the form the draft step asks for, or `undefined` when it is. */
function formProblem({ title, body }: typeof draft.infer): string | undefined {
  const lines = body.split('\n');
  if (lines[0] !== `# ${title}`) return `the body does not start with the line "# ${title}"`;
  const missing = ['## Goal', '## Work'].find((heading) => !lines.includes(heading));
  return missing === undefined ? undefined : `the body has no heading "${missing}"`;
}

/**
 * `plan`: drafts a plan with the owner and files it. The `draft` agent task inspects the
 * repository and answers questions, which the owner answers in `answer`, or a draft, which the
 * owner accepts in `accept`; feedback goes back to `draft`, as does the reason a filing was
 * refused. The accepted draft is filed in the records repository, which is then checked, a check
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
  },
  build: (puni) =>
    new StateGraph(PlanState)
      .addNode(
        ...agentTask<Shape, Update, typeof draftReply>('draft', {
          instructions: `${stepText(planInspect)}\n${stepText(planDraft)}`,
          input: ({ puniInputs, answers, proposal, feedback }) => ({
            goal: puniInputs['goal'],
            ...(puniInputs['supersedes'] === undefined
              ? {}
              : { supersedes: puniInputs['supersedes'] }),
            answers,
            ...(proposal === undefined ? {} : { draft: proposal }),
            ...(feedback === undefined ? {} : { feedback }),
          }),
          reply: {
            schema: draftReply,
            judge: (reply) => {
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
              return Promise.resolve(
                reason === undefined
                  ? { kind: 'accepted', update: { questions: [], proposal: reply.draft } }
                  : { kind: 'refused', reason },
              );
            },
          },
          then: {
            targets: ['answer', 'accept'],
            route: (update) => (update.proposal === undefined ? 'answer' : 'accept'),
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
            'Read the draft with its assumptions and open questions. Accept it to file it, or say in feedback what to change.',
          input: ({ proposal }) => ({ draft: proposal }),
          reply: {
            schema: acceptReply,
            judge: ({ accepted, feedback = '' }) =>
              Promise.resolve(
                accepted
                  ? { kind: 'accepted', update: { feedback: undefined } }
                  : feedback.trim() === ''
                    ? { kind: 'refused', reason: 'a draft sent back needs feedback' }
                    : { kind: 'accepted', update: { feedback } },
              ),
          },
          then: {
            targets: ['file', 'draft'],
            route: (update) => (update.feedback === undefined ? 'file' : 'draft'),
          },
        }),
      )
      .addNode(
        ...runTask<Shape, Update>('file', {
          run: async ({ puniInputs, proposal }, env) => {
            if (proposal === undefined) throw new Error('the plan was accepted without a draft');
            try {
              const { output } = await puni.navigator.plan.add({
                input: { ...proposal, supersedes: puniInputs['supersedes'] },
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
      .addEdge(START, 'draft')
      .addConditionalEdges('file', ({ filed }) => (filed === undefined ? 'draft' : 'check'), [
        'draft',
        'check',
      ])
      .addEdge('check', END),
};

/** `plan-stress-test`'s state: puni's channels and the report. */
const StressState = Annotation.Root({ ...puniChannels, report: latest<string>() });

/** `plan-stress-test`: an agent's report on a goal or draft plan against the repository; it files nothing. */
export const planStressTest: GraphWorkflow<object> = {
  name: 'plan-stress-test',
  description: 'Stress-test a goal or draft plan against the repository, filing nothing.',
  inputs: { subject: { description: 'The goal or draft plan, or the path of one.' } },
  build: () =>
    new StateGraph(StressState)
      .addNode(
        ...agentTask<typeof StressState.State, typeof StressState.Update, typeof stressReply>(
          'inspect',
          {
            instructions: `${stepText(planInspect)}\n${stepText(planStressTestStep)}`,
            input: ({ puniInputs }) => ({ subject: puniInputs['subject'] }),
            reply: {
              schema: stressReply,
              judge: ({ report }) => Promise.resolve({ kind: 'accepted', update: { report } }),
            },
            then: END,
          },
        ),
      )
      .addEdge(START, 'inspect'),
};
