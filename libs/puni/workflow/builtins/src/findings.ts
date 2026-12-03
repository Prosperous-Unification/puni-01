import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import type { Point } from '@puni-monorepo/shared-points';
import type { ServiceCall } from '@puni-monorepo/shared-service';
import {
  blockTask,
  type GraphWorkflow,
  puniChannels,
  runTask,
} from '@puni-monorepo/shared-workflow';
import {
  findingTasks,
  pointChannels,
  type PointCriterion,
  readResolve,
  resolveInput,
  resolveTask,
  settleSettingsOf,
  waitsForOwner,
} from './point-tasks';
import { fileOrAsk, recordChannels, recordTask, recordValuesOf } from './record-task';

/** One SDK call as a workflow sees it: its bag in, its output out. */
type Call<Input, Output> = (call: ServiceCall<Input>) => Promise<{ readonly output: Output }>;

/** What a started review answers: what is reviewed and how, its criteria and its run limit. */
interface ReviewTask {
  readonly criteria?: readonly PointCriterion[];
  readonly maxRuns?: number;
}

/** A finding as a review record holds it. */
interface Finding {
  readonly id: string;
  readonly title: string;
  readonly criteria: readonly string[];
  readonly evidence: readonly string[];
  readonly improvement: string;
  readonly impact: number;
  readonly rationale: string;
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
      readonly file: Call<
        {
          readonly state: string;
          readonly title: string;
          readonly topics: string;
          readonly summary: string;
          readonly completed: {
            readonly runs: readonly number[];
            readonly findings: readonly Finding[];
          };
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
  journal: { description: 'Where the review keeps what it reviews, outside the checkout.' },
  title: { description: 'The title of the findings record.' },
  topics: { description: 'The comma-separated topics of the findings record.' },
  summary: { description: 'The one-line summary of the findings record.' },
  resolve: resolveInput,
};

/** A channel holding the last value written to it, `undefined` until then. */
const latest = <Value>() =>
  Annotation<Value | undefined>({ reducer: (_, next) => next, default: () => undefined });

/** A review workflow's state: puni's channels, the points, what is reviewed, the filed record and the check's summary. */
const ReviewState = Annotation.Root({
  ...puniChannels,
  ...pointChannels,
  ...recordChannels,
  review: latest<ReviewTask>(),
  filed: latest<{ readonly path: string; readonly findings: readonly unknown[] }>(),
  checkSummary: latest<string>(),
});
type Shape = typeof ReviewState.State;
type Update = Partial<Shape>;

/** What a finding's record says should be done: the resolution, else the recommended option, then the options. */
function improvementOf(point: Point): string {
  const { options, recommended, resolution } = point;
  const textOf = (id: string | undefined) => options.find((option) => option.id === id)?.text;
  const advice = textOf(recommended);
  const decided =
    resolution === undefined
      ? undefined
      : `${resolution.outcome}${
          resolution.option === undefined ? '' : ` ${resolution.option}`
        }${resolution.text === undefined ? '' : ` (${resolution.text})`} by ${resolution.by}: ${resolution.reason}`;
  return [
    advice === undefined ? 'No option is recommended.' : `Recommended: ${advice}`,
    ...options.map(({ id, text, consequences }) => `Option ${id}: ${text} ${consequences}`),
    ...(decided === undefined ? [] : [`Resolution: ${decided}`]),
  ].join(' ');
}

/** The scored `points` as a record's findings, by descending impact. */
function findingsOf(points: readonly Point[]): readonly Finding[] {
  return points
    .map((point) => ({
      id: point.id,
      title: point.title,
      criteria: point.criteria,
      evidence: point.evidence,
      improvement: improvementOf(point),
      impact: point.impact ?? 0,
      rationale: point.rationale ?? '',
    }))
    .toSorted((left, right) => right.impact - left.impact);
}

/**
 * A workflow running a findings review. It starts the review from the request `requestOf` makes of
 * the run's inputs, which pins what is reviewed at `journal`; then points are found, scored and, when
 * the input `resolve` asks, resolved, as `findingTasks` and `resolveTask` say; then it files them in
 * the records repository, refused when the reviewed working tree changed, and checks that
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
    build: (puni) => {
      const tasks = findingTasks<Shape>({
        subject: ({ review }) => review,
        criteria: ({ review }) => review?.criteria ?? [],
        maxRuns: ({ review }) => review?.maxRuns ?? 1,
        alwaysEvidence: true,
        none: 'file',
        settings: ({ puniInputs }) => settleSettingsOf(puniInputs),
      });
      return new StateGraph(ReviewState)
        .addNode(
          ...runTask<Shape, Update>('start', {
            run: async ({ puniInputs }, env) => {
              readResolve(puniInputs);
              const { output } = await puni.burokrat.review.start({
                input: { ...options.requestOf(puniInputs), state: puniInputs['journal'] ?? '' },
                env,
              });
              return { review: output };
            },
          }),
        )
        .addNode(...tasks.find)
        .addNode(...tasks.merge)
        .addNode(...tasks.score)
        .addNode(...tasks.settle)
        .addNode(...resolveTask<Shape>('file'))
        .addNode(
          ...runTask<Shape, Update>('file', {
            run: (state, env) =>
              fileOrAsk(() =>
                puni.burokrat.review.file({
                  input: {
                    state: state.puniInputs['journal'] ?? '',
                    ...recordValuesOf(state),
                    completed: { runs: state.added, findings: findingsOf(state.points) },
                  },
                  env,
                }),
              ),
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
        .addEdge('start', 'find')
        .addConditionalEdges('settle', (state) => (waitsForOwner(state) ? 'resolve' : 'file'), [
          'resolve',
          'file',
        ])
        .addNode(...recordTask<Shape>())
        .addConditionalEdges('file', ({ filed }) => (filed === undefined ? 'record' : 'check'), [
          'record',
          'check',
        ])
        .addEdge('check', END);
    },
  };
}

/** `findings`: a findings review against the criteria of a review request file. */
export const findings = reviewWorkflow({
  name: 'findings',
  description:
    'Review the repository against criteria with fresh agents, and file the ranked findings.',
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
