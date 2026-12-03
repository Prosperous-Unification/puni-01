import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { formatPoints } from '@puni-monorepo/shared-points';
import type { ServiceCall } from '@puni-monorepo/shared-service';
import {
  blockTask,
  type GraphWorkflow,
  puniChannels,
  runTask,
} from '@puni-monorepo/shared-workflow';
import { planCriteria } from './plan-criteria';
import { fileOrAsk, recordChannels, recordTask, recordValuesOf } from './record-task';
import {
  findingTasks,
  pointChannels,
  readResolve,
  resolveInput,
  resolveTask,
  settleSettingsOf,
  waitsForOwner,
} from './point-tasks';

/** One SDK call as a workflow sees it: its bag in, its output out. */
type Call<Input, Output> = (call: ServiceCall<Input>) => Promise<{ readonly output: Output }>;

/** The part of the `puni.*` SDK `plan-stress-test` calls. */
export interface PlanStressTestSdk {
  readonly navigator: {
    readonly research: {
      readonly add: Call<
        {
          readonly title: string;
          readonly topics: string;
          readonly summary: string;
          readonly body: string;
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

const latest = <Value>() =>
  Annotation<Value | undefined>({ reducer: (_, next) => next, default: () => undefined });

/** `plan-stress-test`'s state: puni's channels, the points, the report, the filed record and the check's summary. */
const StressState = Annotation.Root({
  ...puniChannels,
  ...pointChannels,
  ...recordChannels,
  report: latest<string>(),
  filed: latest<{ readonly path: string }>(),
  checkSummary: latest<string>(),
});
type Shape = typeof StressState.State;
type Update = Partial<Shape>;

const recordInputs = ['title', 'topics', 'summary'] as const;

/** Why `inputs` cannot be used, or `undefined`. */
function inputProblem(inputs: Readonly<Record<string, string>>): string | undefined {
  readResolve(inputs);
  const { save = 'off' } = inputs;
  if (save !== 'on' && save !== 'off') {
    return `the input save is ${save}, which is neither on nor off`;
  }
  const missing = recordInputs.find((name) => (inputs[name] ?? '').trim() === '');
  return save === 'on' && missing !== undefined
    ? `the input ${missing} is missing, which save=on needs`
    : undefined;
}

/**
 * `plan-stress-test`: the points a plan's stress test finds in a goal or draft plan, scored and
 * ranked, as a report. With `resolve`, each gets a resolution: by the rules and the owner when
 * `mixed`, and by the owner alone, small points aside, when `owner`. With `save`, the report is
 * filed as a research record. Nothing is changed.
 */
export const planStressTest: GraphWorkflow<PlanStressTestSdk> = {
  name: 'plan-stress-test',
  description: 'Stress-test a goal or draft plan, and resolve or save what it finds when asked.',
  inputs: {
    subject: { description: 'The goal or draft plan, or the path of one.' },
    resolve: resolveInput,
    save: { description: 'on or off (the default): whether the report is filed.', optional: true },
    title: { description: 'The title of the saved record.', optional: true },
    topics: { description: 'The comma-separated topics of the saved record.', optional: true },
    summary: { description: 'The one-line summary of the saved record.', optional: true },
  },
  build: (puni) => {
    const tasks = findingTasks<Shape>({
      subject: ({ puniInputs }) => puniInputs['subject'],
      criteria: () => planCriteria,
      maxRuns: () => 3,
      none: 'conclude',
      settings: ({ puniInputs }) => settleSettingsOf(puniInputs),
    });
    return new StateGraph(StressState)
      .addNode(
        ...runTask<Shape, Update>('settings', {
          run: ({ puniInputs }) => {
            const problem = inputProblem(puniInputs);
            if (problem !== undefined) throw new Error(problem);
            return Promise.resolve({});
          },
        }),
      )
      .addNode(...tasks.find)
      .addNode(...tasks.merge)
      .addNode(...tasks.score)
      .addNode(...tasks.settle)
      .addNode(...resolveTask<Shape>('conclude'))
      .addNode(
        ...runTask<Shape, Update>('conclude', {
          run: ({ points }) => Promise.resolve({ report: formatPoints(points) }),
        }),
      )
      .addNode(
        ...runTask<Shape, Update>('file', {
          run: (state, env) => {
            const { puniInputs, report = '' } = state;
            const values = recordValuesOf(state);
            const subject = (puniInputs['subject'] ?? '').replaceAll(/^/gmu, '> ');
            return fileOrAsk(() =>
              puni.navigator.research.add({
                input: {
                  ...values,
                  body: `# ${values.title}\n\n## Subject\n\n${subject}\n\n## Points\n\n${report}\n`,
                },
                env,
              }),
            );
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
      .addEdge('settings', 'find')
      .addConditionalEdges('settle', (state) => (waitsForOwner(state) ? 'resolve' : 'conclude'), [
        'resolve',
        'conclude',
      ])
      .addConditionalEdges(
        'conclude',
        ({ puniInputs }) => (puniInputs['save'] === 'on' ? 'file' : END),
        ['file', END],
      )
      .addNode(...recordTask<Shape>())
      .addConditionalEdges('file', ({ filed }) => (filed === undefined ? 'record' : 'check'), [
        'record',
        'check',
      ])
      .addEdge('check', END);
  },
};
