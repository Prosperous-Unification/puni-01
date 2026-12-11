import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import {
  formatPoints,
  formatProvenPoints,
  type PuniWorkflowPointCriterion,
} from '@puni-monorepo/shared-points';
import type { PuniServiceCallEnv, PuniServiceCall } from '@puni-monorepo/shared-service';
import { stressTemplateId } from '@puni-monorepo/shared-records';
import {
  envOf,
  type PuniGraphTask,
  type PuniGraphWorkflow,
  type PuniTestRuns,
  puniChannels,
  createTask,
} from '@puni-monorepo/shared-workflow';
import { type PuniFindingsSdk, findingsOf, type PuniReviewTask } from './findings';
import type { PuniReviewTestSource } from './find-code';
import {
  type PuniStressSdk,
  type PuniStressSubject,
  stressBody,
  stressVerificationTasks,
} from './stress';
import { stressSubject } from './review-subject';
import {
  createFindingTasks,
  findVisits,
  nextAfterProof,
  proveTargets,
  pointChannels,
  readResolve,
  cutInputs,
  readCuts,
  resolveInput,
  createResolutionTask,
  settleSettingsOf,
  waitsForOwner,
} from './point-tasks';
import {
  createCheckTask,
  fileOrAsk,
  recordChannels,
  createRecordTask,
  recordValuesOf,
} from './record-task';
import { lastValueChannel, requireKept } from './closing';
import {
  PuniWorkflowInputInvalid,
  PuniReviewRefused,
  PuniReviewRunsExceeded,
  PuniRunStateMissing,
} from './failures';

/** `check` runs each time the node runs: before each paid agent round, each judged reply and each settling. */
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

const stressRuns = 3;

function boundedRuns(maxRuns: number): number {
  if (maxRuns > findVisits) {
    throw new PuniReviewRunsExceeded({ details: { asked: maxRuns, most: findVisits } });
  }
  return maxRuns;
}

function readRuns(inputs: Readonly<Record<string, string>>): number | undefined {
  const text = inputs['runs'];
  if (text === undefined) return undefined;
  const runs = Number(text);
  if (text.trim() === '' || !Number.isInteger(runs) || runs < 1) {
    throw new PuniWorkflowInputInvalid({
      details: { reason: `the input runs is ${text}, which is not a whole number of at least 1` },
    });
  }
  return boundedRuns(runs);
}

/** Each source a review gives `testRuns` has, as its root, the checkout root the review resolved; {@link testSourceOf} builds it. */
export type PuniReviewSdk = PuniFindingsSdk &
  PuniStressSdk & {
    readonly testRuns: PuniTestRuns;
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

const ReviewState = Annotation.Root({
  ...puniChannels,
  ...pointChannels,
  ...recordChannels,
  subject: lastValueChannel<PuniStressSubject>(),
  review: lastValueChannel<PuniReviewTask>(),
  report: lastValueChannel<string>(),
  filed: lastValueChannel<{ readonly path: string }>(),
  checkSummary: lastValueChannel<string>(),
});
type Shape = typeof ReviewState.State;
type Update = Partial<Shape>;

// The one test source of a code review, so no scratch or proof run falls back to the commit alone.
function testSourceOf(review: PuniReviewTask | undefined): PuniReviewTestSource {
  const { root, commit, snapshot, snapshotRef } = review ?? {};
  const missing = (reason: string) => new PuniRunStateMissing({ details: { reason } });
  if (root === undefined || commit === undefined) {
    throw missing('the code review kept no root and commit from its start, which its tests need');
  }
  if (snapshot === undefined && snapshotRef === undefined) return { root, commit };
  if (snapshot === undefined || snapshotRef === undefined) {
    throw missing(
      `the code review kept ${snapshot === undefined ? 'a snapshotRef without its snapshot' : 'a snapshot without its snapshotRef'}, so its tests would run at the commit alone`,
    );
  }
  return { root, commit, snapshot: { ref: snapshotRef, digest: snapshot } };
}

function templateOf(inputs: Readonly<Record<string, string>>) {
  const [id = '', version] = (inputs['template'] ?? '').split('@');
  return { id, version };
}

const isStress = (inputs: Readonly<Record<string, string>>): boolean =>
  templateOf(inputs).id === stressTemplateId;

const saves = (inputs: Readonly<Record<string, string>>): boolean => inputs['save'] !== 'off';

function reviewInputProblem(inputs: Readonly<Record<string, string>>): string | undefined {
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

export const reviewWorkflow: PuniGraphWorkflow<PuniReviewSdk> = {
  name: 'review',
  description:
    'Review a subject against a template or criteria with fresh agents, and file or show the ranked points.',
  inputs: {
    subject: {
      description:
        'What is reviewed: paths, commits, a record or a goal. For stress, use records: <path> to load a record body.',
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
    const tasks = createFindingTasks<Shape>({
      subject: ({ puniInputs, subject, review: started }) =>
        isStress(puniInputs) ? subject : started,
      criteria: ({ review: started }) => started?.criteria ?? [],
      maxRuns: ({ review: started }) => started?.maxRuns ?? 1,
      alwaysEvidence: ({ puniInputs }) => !isStress(puniInputs),
      none: 'conclude',
      settings: ({ puniInputs }) => settleSettingsOf(puniInputs),
      proving: {
        isCode: ({ puniInputs }) => !isStress(puniInputs),
        testRuns: () => puni.testRuns,
        source: ({ review: started }) => testSourceOf(started),
      },
    });
    const verification = stressVerificationTasks<Shape>(({ review }) => review?.criteria ?? []);
    const finish = ({ puniInputs }: Shape) => (saves(puniInputs) ? 'file' : END);
    /** So no round is paid for on a tree that changed since the review started. */
    const unchanged = async ({ puniInputs }: Shape, env: PuniServiceCallEnv) => {
      if (isStress(puniInputs)) return;
      await puni.burokrat.review.next({ input: { state: puniInputs['journal'] ?? '' }, env });
    };
    return new StateGraph(ReviewState)
      .addNode(
        ...createTask<Shape, Update>('start', {
          run: async ({ puniInputs }, env) => {
            const problem = reviewInputProblem(puniInputs);
            if (problem !== undefined)
              throw new PuniReviewRefused({ details: { reason: problem } });
            const { id, version } = templateOf(puniInputs);
            if (isStress(puniInputs)) {
              const subject = stressSubject(puni, puniInputs['subject'] ?? '', env, {
                save: saves(puniInputs),
              });
              const found = puni.checkoutRegistry.locate(env.workspace.root);
              const root = puni.checkoutRegistry.resolve(found, 'system-state').root;
              const { criteria } = puni.reviewTemplates.load(root, id, version);
              const maxRuns = readRuns(puniInputs) ?? stressRuns;
              return { subject, review: { criteria, maxRuns } };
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
            boundedRuns(output.maxRuns ?? 1);
            return { review: output };
          },
        }),
      )
      .addNode(...checkedFirst(tasks.find, unchanged))
      .addNode(...checkedFirst(tasks.findCode, unchanged))
      .addNode(...checkedFirst(tasks.merge, unchanged))
      .addNode(...checkedFirst(tasks.prove, unchanged))
      .addNode(...checkedFirst(tasks.score, unchanged))
      .addNode(...checkedFirst(tasks.settle, unchanged))
      .addNode(...createResolutionTask<Shape>('conclude'))
      .addNode(
        ...createTask<Shape, Update>('conclude', {
          // A code review reports its points as it files them, by proof standing, then impact.
          run: async ({ points, puniInputs }, env) => {
            if (isStress(puniInputs)) return { report: formatPoints(points) };
            await puni.burokrat.review.next({ input: { state: puniInputs['journal'] ?? '' }, env });
            return { report: formatProvenPoints(points) };
          },
        }),
      )
      .addNode(
        ...createTask<Shape, Update>('file', {
          // A refused filing asks for the record's values again; ten refusals end the run.
          visits: 10,
          run: (state, env) => {
            const values = recordValuesOf(state);
            if (!isStress(state.puniInputs)) {
              return fileOrAsk(() =>
                puni.burokrat.review.file({
                  input: {
                    state: state.puniInputs['journal'] ?? '',
                    ...values,
                    completed: {
                      runs: state.added,
                      findings: findingsOf(state.points),
                      points: state.points,
                    },
                  },
                  env,
                }),
              );
            }
            const body = stressBody(
              values.title,
              requireKept(state.subject, 'research subject'),
              requireKept(state.report, 'research report draft'),
              state.points,
            );
            return fileOrAsk(() =>
              puni.navigator.research.add({ input: { ...values, body }, env }),
            );
          },
        }),
      )
      .addNode(...verification.verify)
      .addNode(...verification.verified)
      .addNode(...createRecordTask<Shape>())
      .addNode(...createCheckTask<Shape>(puni))
      .addEdge(START, 'start')
      .addConditionalEdges(
        'start',
        ({ puniInputs }) => (isStress(puniInputs) ? 'find' : 'find-code'),
        ['find', 'find-code'],
      )
      .addConditionalEdges('prove', nextAfterProof, [...proveTargets])
      .addConditionalEdges('settle', (state) => (waitsForOwner(state) ? 'resolve' : 'conclude'), [
        'resolve',
        'conclude',
      ])
      .addConditionalEdges(
        'conclude',
        (state) =>
          isStress(state.puniInputs) &&
          state.points.some(({ resolution }) => resolution?.effect === 'change')
            ? 'verify'
            : finish(state),
        ['verify', 'file', END],
      )
      .addConditionalEdges('verified', finish, ['file', END])
      .addConditionalEdges('file', ({ filed }) => (filed === undefined ? 'record' : 'check'), [
        'record',
        'check',
      ])
      .addEdge('check', END);
  },
};
