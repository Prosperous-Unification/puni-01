import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { nameRepository, type RepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import { formatPoints, hostPathIn, planCriteria } from '@puni-monorepo/shared-points';
import type { Env, ServiceCall } from '@puni-monorepo/shared-service';
import {
  blockTask,
  type GraphWorkflow,
  puniChannels,
  runTask,
} from '@puni-monorepo/shared-workflow';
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

/** The part of the `puni.*` SDK `plan-stress-test` calls, the registry its repositories are found by, and what is on the disk. */
export interface PlanStressTestSdk {
  readonly fileSystem: { exists(path: string): boolean };
  readonly checkoutRegistry: RepositoryRegistryResource;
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

/** `plan-stress-test`'s state: puni's channels, the subject every step is given, the points, the report, the filed record and the check's summary. */
const StressState = Annotation.Root({
  ...puniChannels,
  ...pointChannels,
  ...recordChannels,
  subject: latest<string>(),
  report: latest<string>(),
  filed: latest<{ readonly path: string }>(),
  checkSummary: latest<string>(),
});
type Shape = typeof StressState.State;
type Update = Partial<Shape>;

/** Raised when a route or a judge changes what a run in flight would do. */
const revision = 1;

const recordInputs = ['title', 'topics', 'summary'] as const;

/** A directory of one of a run's repositories, and how a record names that repository. */
interface RepositoryPlace {
  readonly name: 'code' | 'records';
  readonly root: string;
}

/**
 * The directories of the repositories a run in `env` works for: the code checkout it works in, the
 * records repository, and the code checkout beside that, which a run's own worktree is made from.
 */
function repositoryPlaces(
  registry: RepositoryRegistryResource,
  { workspace }: Env,
): readonly RepositoryPlace[] {
  const found = registry.locate(workspace.root);
  const state = registry.resolve(found, 'system-state');
  const records = registry.resolve(found, 'system-records');
  const name = nameRepository(found.registry.repos['system-state']);
  return [
    { name: 'code', root: state.root },
    { name: 'records', root: records.root },
    { name: 'code', root: join(dirname(records.root), name) },
  ];
}

/**
 * `subject` as a record may hold it, a path in one of the repositories at `places` as that
 * repository's name and its path there; or why it may not be held: it names a path of this host that
 * is in none of them. One line that starts with `/`, `./` or `../`, the last two read from the first
 * of `places`, is a path where it or its directory, but for `/`, `exists`: "/login is slow" is none.
 * One that starts with `~/` is always a path.
 */
export function recordedSubject(
  subject: string,
  places: readonly RepositoryPlace[],
  exists: (path: string) => boolean,
): { readonly text: string } | { readonly problem: string } {
  const problem =
    'the input subject names a path of this host that is in neither the code repository nor the records repository; give its text, or a path in one of them';
  const text = subject.trim();
  if (text.startsWith('~/')) return { problem };
  const path = resolve(places[0]?.root ?? '/', text);
  const isThere = () => exists(path) || (dirname(path) !== '/' && exists(dirname(path)));
  if (/^\.{0,2}\/[^\n]*$/u.test(text) && isThere()) {
    for (const { name, root } of places) {
      const way = relative(root, path);
      if (way === '..' || way.startsWith('../') || isAbsolute(way)) continue;
      return { text: `${name}: ${way === '' ? '.' : way}` };
    }
    return { problem };
  }
  return places.some(({ root }) => hostPathIn([subject], root) !== undefined)
    ? { problem }
    : { text: subject };
}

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
  revision,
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
    const subjectText = (inputs: Readonly<Record<string, string>>, env: Env): string => {
      const places = repositoryPlaces(puni.checkoutRegistry, env);
      const recorded = recordedSubject(inputs['subject'] ?? '', places, (path) =>
        puni.fileSystem.exists(path),
      );
      if ('problem' in recorded) throw new Error(recorded.problem);
      return recorded.text;
    };
    const tasks = findingTasks<Shape>({
      subject: ({ subject }) => subject,
      criteria: () => planCriteria,
      maxRuns: () => 3,
      none: 'conclude',
      settings: ({ puniInputs }) => settleSettingsOf(puniInputs),
    });
    return new StateGraph(StressState)
      .addNode(
        ...runTask<Shape, Update>('settings', {
          run: ({ puniInputs }, env) => {
            const problem = inputProblem(puniInputs);
            if (problem !== undefined) throw new Error(problem);
            const subject =
              puniInputs['save'] === 'on' ? subjectText(puniInputs, env) : puniInputs['subject'];
            return Promise.resolve({ subject });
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
            const { subject = '', report = '' } = state;
            const values = recordValuesOf(state);
            const quoted = subject.replaceAll(/^/gmu, '> ');
            return fileOrAsk(() =>
              puni.navigator.research.add({
                input: {
                  ...values,
                  body: `# ${values.title}\n\n## Subject\n\n${quoted}\n\n## Points\n\n${report}\n`,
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
