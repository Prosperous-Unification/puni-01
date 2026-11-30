import { CallRefused, type ServiceCall } from '@puni-monorepo/shared-service';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import {
  agentTask,
  blockTask,
  type GraphWorkflow,
  puniChannels,
  runTask,
} from '@puni-monorepo/shared-workflow';
import reviewStep from './findings-review.md' with { type: 'text' };

/** The review step's instructions as an agent reads them: the file without its front matter. */
const instructions = reviewStep.replace(/^---\n[\s\S]*?\n---\n+/u, '');

/** One SDK call as a workflow sees it: its bag in, its output out. */
type Call<Input, Output> = (call: ServiceCall<Input>) => Promise<{ readonly output: Output }>;

/** A review task as the review answers it: its step, and what the step needs. */
interface ReviewTask {
  readonly kind: string;
}

/**
 * The part of the `puni.*` SDK `findings` calls, by the shape it relies on. The app binds the
 * workflow to the real SDK, so the compiler checks that SDK has this shape.
 */
export interface FindingsSdk {
  readonly burokrat: {
    readonly review: {
      readonly start: Call<
        | { readonly request: string; readonly state: string }
        | { readonly requested: unknown; readonly state: string },
        ReviewTask
      >;
      readonly submit: Call<{ readonly state: string; readonly response: unknown }, ReviewTask>;
      readonly file: Call<
        {
          readonly state: string;
          readonly title: string;
          readonly topics: string;
          readonly summary: string;
        },
        { readonly path: string; readonly findings: readonly unknown[] }
      >;
    };
    readonly check: Call<
      { readonly repo: 'system-records' },
      { readonly summary: string; readonly findings: readonly unknown[] }
    >;
  };
}

/** The inputs every review workflow takes, beside those that make its request. */
const recordInputs = {
  journal: { description: 'Where the review keeps its journal, outside the checkout.' },
  title: { description: 'The title of the findings record.' },
  topics: { description: 'The comma-separated topics of the findings record.' },
  summary: { description: 'The one-line summary of the findings record.' },
};

/** A channel holding the last value written to it, `undefined` until then. */
const latest = <Value>() =>
  Annotation<Value | undefined>({ reducer: (_, next) => next, default: () => undefined });

/** A review workflow's state: puni's channels, the review's first task, whether it completed, the filed record and the check's summary. */
const ReviewState = Annotation.Root({
  ...puniChannels,
  firstReviewTask: latest<ReviewTask>(),
  reviewComplete: latest<true>(),
  filed: latest<{ readonly path: string; readonly findings: readonly unknown[] }>(),
  checkSummary: latest<string>(),
});
type Shape = typeof ReviewState.State;
type Update = typeof ReviewState.Update;

/**
 * A workflow running a findings review as `puni burokrat review` runs one, with the review's
 * steps handed to an agent one at a time. It starts the review from the request `requestOf`
 * makes of the run's inputs, its journal at `journal`; then the `review` agent task is handed
 * each discovery, compare and score task in turn, its replies submitted to the review, a refused
 * one naming why; then it files the scored findings in the records repository and checks that
 * repository, a check with findings blocking the run until they are fixed.
 */
function reviewWorkflow(options: {
  readonly name: string;
  readonly description: string;
  readonly inputs: GraphWorkflow<FindingsSdk>['inputs'];
  readonly requestOf: (
    inputs: Readonly<Record<string, string>>,
  ) => { readonly request: string } | { readonly requested: unknown };
}): GraphWorkflow<FindingsSdk> {
  return {
    name: options.name,
    description: options.description,
    inputs: { ...options.inputs, ...recordInputs },
    build: (puni) =>
      new StateGraph(ReviewState)
        .addNode(
          ...runTask<Shape, Update>('start', {
            run: async ({ puniInputs }, env) => {
              const { output } = await puni.burokrat.review.start({
                input: { ...options.requestOf(puniInputs), state: puniInputs['journal'] ?? '' },
                env,
              });
              return { firstReviewTask: output };
            },
          }),
        )
        .addNode(
          ...agentTask<Shape, Update>('review', {
            instructions,
            input: (state) => state.firstReviewTask,
            reply: {
              schema: {
                type: 'object',
                properties: { kind: { enum: ['discover', 'compare', 'score'] } },
                required: ['kind'],
              },
              judge: async (reply, { puniInputs }, env) => {
                try {
                  const { output: next } = await puni.burokrat.review.submit({
                    input: { state: puniInputs['journal'] ?? '', response: reply },
                    env,
                  });
                  return next.kind === 'complete'
                    ? { kind: 'accepted', update: { reviewComplete: true } }
                    : { kind: 'again', nextInput: next };
                } catch (cause) {
                  if (cause instanceof CallRefused)
                    return { kind: 'refused', reason: cause.message };
                  throw cause;
                }
              },
            },
            then: 'file',
          }),
        )
        .addNode(
          ...runTask<Shape, Update>('file', {
            run: async ({ puniInputs }, env) => {
              const { output } = await puni.burokrat.review.file({
                input: {
                  state: puniInputs['journal'] ?? '',
                  title: puniInputs['title'] ?? '',
                  topics: puniInputs['topics'] ?? '',
                  summary: puniInputs['summary'] ?? '',
                },
                env,
              });
              return { filed: output };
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
        .addEdge(START, 'start')
        .addEdge('start', 'review')
        .addEdge('file', 'check')
        .addEdge('check', END),
  };
}

/** `findings`: a findings review against the criteria of a review request file. */
export const findings = reviewWorkflow({
  name: 'findings',
  description:
    'Review the repository against criteria with fresh agents, and file the scored findings.',
  inputs: { request: { description: 'The review request JSON file, as review start reads it.' } },
  requestOf: (inputs) => ({ request: inputs['request'] ?? '' }),
});

/**
 * `assessment`: a findings review against a versioned assessment template, as
 * `puni burokrat assess templates` lists them, `id@version` or the `id` alone for its latest.
 */
export const assessment = reviewWorkflow({
  name: 'assessment',
  description:
    'Assess the repository against a versioned template with fresh agents, and file the findings.',
  inputs: {
    template: { description: 'The template, as id@version or id for its latest version.' },
    subject: { description: 'What the assessment covers.' },
    instruction: { description: 'What the reviewers are asked to do.' },
  },
  requestOf: (inputs) => {
    const [id = '', version] = (inputs['template'] ?? '').split('@');
    return {
      requested: {
        subject: inputs['subject'] ?? '',
        instruction: inputs['instruction'] ?? '',
        template: version === undefined ? { id } : { id, version },
      },
    };
  },
});
