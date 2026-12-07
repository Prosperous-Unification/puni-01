import { isAbsolute, relative, resolve } from 'node:path';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { formatPoints, type PuniWorkflowPointCriterion } from '@puni-monorepo/shared-points';
import type { PuniServiceCallEnv, PuniServiceCall } from '@puni-monorepo/shared-service';
import { stressTemplateId } from '@puni-monorepo/shared-records';
import {
  envOf,
  type PuniGraphTask,
  type PuniGraphWorkflow,
  puniChannels,
  runTask,
} from '@puni-monorepo/shared-workflow';
import { type PuniFindingsSdk, findingsOf } from './findings';
import {
  type PuniStressSdk,
  recordedSubject,
  type PuniRepositoryPlace,
  repositoryPlaces,
  stressBody,
} from './stress';
import {
  findingTasks,
  pointChannels,
  readResolve,
  cutInputs,
  readCuts,
  resolveInput,
  resolveTask,
  settleSettingsOf,
  waitsForOwner,
} from './point-tasks';
import { checkTask, fileOrAsk, recordChannels, recordTask, recordValuesOf } from './record-task';

/**
 * `task` with `check` run first, each time its node runs: before each round an agent is paid for,
 * before a reply handed back is judged, and before the rules settle the points scored.
 */
function checkedFirst<State, Update>(
  task: PuniGraphTask<State, Update>,
  check: (state: State, env: PuniServiceCallEnv) => Promise<unknown>,
): PuniGraphTask<State, Update> {
  const [id, action, options] = task;
  return [
    id,
    async (state, config) => {
      await check(state, envOf(config));
      return action(state, config);
    },
    options,
  ];
}

/** The template that stress-tests a goal or a plan rather than reviewing code. */

/** How many discovery runs a stress test takes at most, unless the input `runs` says. */
const stressRuns = 3;

/**
 * The input `runs`, or `undefined` when it is not given.
 *
 * @throws Error when it is not a whole number of at least 1.
 */
function readRuns(inputs: Readonly<Record<string, string>>): number | undefined {
  const text = inputs['runs'];
  if (text === undefined) return undefined;
  const runs = Number(text);
  if (text.trim() === '' || !Number.isInteger(runs) || runs < 1) {
    throw new Error(`the input runs is ${text}, which is not a whole number of at least 1`);
  }
  return runs;
}

/**
 * The part of the `puni.*` SDK `review` calls, and the review templates it loads the stress
 * template from, as `puni burokrat assess templates` lists them. `review.next` reopens a code
 * review's journal, which refuses a working tree that changed since the review started.
 */
export type PuniReviewSdk = PuniFindingsSdk &
  PuniStressSdk & {
    readonly burokrat: {
      readonly review: {
        readonly next: (
          call: PuniServiceCall<{ readonly state: string }>,
        ) => Promise<{ readonly output: unknown }>;
      };
    };
    readonly reviewTemplates: {
      load(
        root: string,
        id: string,
        version?: string,
      ): { readonly criteria: readonly PuniWorkflowPointCriterion[] };
    };
  };

const latest = <Value>() =>
  Annotation<Value | undefined>({ reducer: (_, next) => next, default: () => undefined });

/** `review`'s state: puni's channels, the points, what is reviewed and by which criteria, the report, the filed record and the check's summary. */
const ReviewState = Annotation.Root({
  ...puniChannels,
  ...pointChannels,
  ...recordChannels,
  /** The subject of a stress test, as its record may hold it. */
  subject: latest<string>(),
  /** What a code review started, or the stress template's criteria and run limit. */
  review: latest<{
    readonly criteria?: readonly PuniWorkflowPointCriterion[];
    readonly maxRuns?: number;
  }>(),
  report: latest<string>(),
  filed: latest<{ readonly path: string }>(),
  checkSummary: latest<string>(),
});
type Shape = typeof ReviewState.State;
type Update = Partial<Shape>;

/** The template input as its id and, when given, its version. */
function templateOf(inputs: Readonly<Record<string, string>>) {
  const [id = '', version] = (inputs['template'] ?? '').split('@');
  return { id, version };
}

/** Whether a run stress-tests its subject rather than reviewing code. */
const isStress = (inputs: Readonly<Record<string, string>>): boolean =>
  templateOf(inputs).id === stressTemplateId;

/** Whether a run files its record: `save` is `on`, the default, or `off`. */
const saves = (inputs: Readonly<Record<string, string>>): boolean => inputs['save'] !== 'off';

/** Why `inputs` cannot be used, or `undefined`. */
export function reviewInputProblem(inputs: Readonly<Record<string, string>>): string | undefined {
  readResolve(inputs);
  readCuts(inputs);
  readRuns(inputs);
  const given = (name: string) => (inputs[name] ?? '').trim() !== '';
  if (given('runs') && given('request')) {
    return 'the input runs is in the request file, as maxRuns, not an input';
  }
  const { save = 'on' } = inputs;
  if (save !== 'on' && save !== 'off') {
    return `the input save is ${save}, which is neither on nor off`;
  }
  if (given('template') === given('request')) {
    return 'give exactly one of the inputs template and request';
  }
  if (given('request')) {
    const named = ['subject', 'instruction'].find(given);
    if (named !== undefined) return `the input ${named} is in the request file, not an input`;
  } else {
    const needed = isStress(inputs) ? ['subject'] : ['subject', 'instruction'];
    const missing = needed.find((name) => !given(name));
    if (missing !== undefined) {
      return `the input ${missing} is missing, which template=${inputs['template'] ?? ''} needs`;
    }
  }
  if (!isStress(inputs) && !given('journal')) {
    return 'the input journal is missing, which a code review needs';
  }
  const missing = ['title', 'topics', 'summary'].find((name) => !given(name));
  return save === 'on' && missing !== undefined
    ? `the input ${missing} is missing, which save=on needs`
    : undefined;
}

/** A word that names a commit id, or a range of commits such as `main..HEAD`. */
const revisionWord = /^(?:[^\s.]\S*\.{2,3}\S+|[0-9a-f]{7,40})$/u;

/**
 * What `subject` names in a code repository of `places`, or `undefined` when it is not code alone.
 * It is code when the whole of it is a path there, as {@link recordedSubject} reads one, or when
 * each of its words is such a path, a path from the code checkout that `exists`, a commit id or a
 * range of commits. A goal that mentions a file is not code.
 */
export function codeIn(
  subject: string,
  places: readonly PuniRepositoryPlace[],
  exists: (path: string) => boolean,
): string | undefined {
  const code = (text: string) => {
    const recorded = recordedSubject(text, places, exists);
    return 'text' in recorded && recorded.text.startsWith('code: ')
      ? recorded.text.slice('code: '.length)
      : undefined;
  };
  const fromCheckout = (word: string) => {
    const root = places[0]?.root;
    if (root === undefined || isAbsolute(word)) return undefined;
    const way = relative(root, resolve(root, word));
    if (way === '..' || way.startsWith('../') || !exists(resolve(root, word))) return undefined;
    return way === '' ? '.' : way;
  };
  const whole = code(subject);
  if (whole !== undefined) return whole;
  const words = subject
    .trim()
    .split(/\s+/u)
    .filter((word) => word !== '');
  const named = words.map((word) =>
    revisionWord.test(word) ? word : (code(word) ?? fromCheckout(word)),
  );
  return words.length > 0 && named.every((each) => each !== undefined)
    ? named.join(', ')
    : undefined;
}

/**
 * `subject` as a stress test's record holds it when `save` is on, else as it is given. Code, as
 * {@link codeIn} reads it, is refused either way: the stress template is not for code.
 *
 * @throws Error naming why the subject cannot be stress-tested.
 */
function stressSubject(
  puni: PuniReviewSdk,
  subject: string,
  env: PuniServiceCallEnv,
  save: boolean,
): string {
  const places = repositoryPlaces(puni.checkoutRegistry, env);
  const exists = (path: string) => puni.fileSystem.exists(path);
  const code = codeIn(subject, places, exists);
  if (code !== undefined) {
    throw new Error(
      `the stress template is not for code, and the subject is code: ${code}; review code with another template, such as code-quality`,
    );
  }
  if (!save) return subject;
  const recorded = recordedSubject(subject, places, exists);
  if ('problem' in recorded) throw new Error(recorded.problem);
  return recorded.text;
}

/**
 * `review`: one review of a subject against a template, by `id` or `id@version`, or against the
 * criteria of a request file. Fresh agents find points, another scores them, the rules settle the
 * small ones and, when `resolve` asks, the owner decides the rest. With `save` on, the default, it
 * files a review record (a `finding`, or an `assessment-review` naming its template) whose findings
 * keep their points' confidence; with `save=off` it files nothing and ends with the ranked points. A code
 * review of the working tree fails when that tree changed since it started, saved or not.
 * The `stress` template, which a team replaces by filing a higher version, stress-tests a goal or
 * a plan instead: its subject is text or a record, never code, and it files a research record.
 */
export const reviewWorkflow: PuniGraphWorkflow<PuniReviewSdk> = {
  name: 'review',
  description:
    'Review a subject against a template or criteria with fresh agents, and file or show the ranked points.',
  inputs: {
    subject: {
      description: 'What is reviewed: paths, commits, a record or a goal.',
      optional: true,
    },
    template: {
      description: 'The template, as id@version or id for its latest; stress for a goal or plan.',
      optional: true,
    },
    request: {
      description: 'The review request JSON file, instead of a template.',
      optional: true,
    },
    instruction: {
      description: 'What the reviewers are asked to do, but for stress.',
      optional: true,
    },
    journal: {
      description: 'Where a code review keeps what it reviews, outside the checkout.',
      optional: true,
    },
    resolve: resolveInput,
    ...cutInputs,
    runs: {
      description: `The most discovery runs (default ${String(stressRuns)} for stress, else the review's own default); not with request, whose file holds it.`,
      optional: true,
    },
    save: { description: 'on (the default) or off: whether the record is filed.', optional: true },
    title: { description: 'The title of the record.', optional: true },
    topics: { description: 'The comma-separated topics of the record.', optional: true },
    summary: { description: 'The one-line summary of the record.', optional: true },
  },
  build: (puni) => {
    const tasks = findingTasks<Shape>({
      subject: ({ puniInputs, subject, review: started }) =>
        isStress(puniInputs) ? subject : started,
      criteria: ({ review: started }) => started?.criteria ?? [],
      maxRuns: ({ review: started }) => started?.maxRuns ?? 1,
      alwaysEvidence: ({ puniInputs }) => !isStress(puniInputs),
      none: 'conclude',
      settings: ({ puniInputs }) => settleSettingsOf(puniInputs),
    });
    /**
     * Refuses a code review whose commit or working tree changed since it started, as
     * `burokrat review next` does, so no round is paid for on a tree that changed.
     */
    const unchanged = async ({ puniInputs }: Shape, env: PuniServiceCallEnv) => {
      if (isStress(puniInputs)) return;
      await puni.burokrat.review.next({ input: { state: puniInputs['journal'] ?? '' }, env });
    };
    return new StateGraph(ReviewState)
      .addNode(
        ...runTask<Shape, Update>('start', {
          run: async ({ puniInputs }, env) => {
            const problem = reviewInputProblem(puniInputs);
            if (problem !== undefined) throw new Error(problem);
            const { id, version } = templateOf(puniInputs);
            if (isStress(puniInputs)) {
              const subject = stressSubject(
                puni,
                puniInputs['subject'] ?? '',
                env,
                saves(puniInputs),
              );
              const found = puni.checkoutRegistry.locate(env.workspace.root);
              const root = puni.checkoutRegistry.resolve(found, 'system-state').root;
              const { criteria } = puni.reviewTemplates.load(root, id, version);
              return { subject, review: { criteria, maxRuns: readRuns(puniInputs) ?? stressRuns } };
            }
            const runs = readRuns(puniInputs);
            const request =
              puniInputs['request'] === undefined
                ? {
                    requested: {
                      subject: puniInputs['subject'],
                      instruction: puniInputs['instruction'],
                      template: version === undefined ? { id } : { id, version },
                      ...(runs === undefined ? {} : { maxRuns: runs }),
                    },
                  }
                : { request: puniInputs['request'] };
            const { output } = await puni.burokrat.review.start({
              input: { ...request, state: puniInputs['journal'] ?? '' },
              env,
            });
            return { review: output };
          },
        }),
      )
      .addNode(...checkedFirst(tasks.find, unchanged))
      .addNode(...checkedFirst(tasks.merge, unchanged))
      .addNode(...checkedFirst(tasks.score, unchanged))
      .addNode(...checkedFirst(tasks.settle, unchanged))
      .addNode(...resolveTask<Shape>('conclude'))
      .addNode(
        ...runTask<Shape, Update>('conclude', {
          run: async ({ points, puniInputs }, env) => {
            if (!isStress(puniInputs)) {
              await puni.burokrat.review.next({
                input: { state: puniInputs['journal'] ?? '' },
                env,
              });
            }
            return { report: formatPoints(points) };
          },
        }),
      )
      .addNode(
        ...runTask<Shape, Update>('file', {
          run: (state, env) => {
            const values = recordValuesOf(state);
            if (!isStress(state.puniInputs)) {
              return fileOrAsk(() =>
                puni.burokrat.review.file({
                  input: {
                    state: state.puniInputs['journal'] ?? '',
                    ...values,
                    completed: { runs: state.added, findings: findingsOf(state.points) },
                  },
                  env,
                }),
              );
            }
            const body = stressBody(values.title, state.subject ?? '', state.report ?? '');
            return fileOrAsk(() =>
              puni.navigator.research.add({ input: { ...values, body }, env }),
            );
          },
        }),
      )
      .addNode(...recordTask<Shape>())
      .addNode(...checkTask<Shape>(puni))
      .addEdge(START, 'start')
      .addEdge('start', 'find')
      .addConditionalEdges('settle', (state) => (waitsForOwner(state) ? 'resolve' : 'conclude'), [
        'resolve',
        'conclude',
      ])
      .addConditionalEdges('conclude', ({ puniInputs }) => (saves(puniInputs) ? 'file' : END), [
        'file',
        END,
      ])
      .addConditionalEdges('file', ({ filed }) => (filed === undefined ? 'record' : 'check'), [
        'record',
        'check',
      ])
      .addEdge('check', END);
  },
};
