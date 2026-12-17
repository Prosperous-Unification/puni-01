import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { formatPoints, formatProvenPoints } from '@puni-monorepo/shared-points';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import { stressTemplateId, type PuniReviewTemplates } from '@puni-monorepo/shared-records';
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
  fileStressRecord,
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
import { fileOrAsk, recordChannels, createRecordTask, recordValuesOf } from './record-task';
import {
  checkSavedRecord,
  recordsRepository,
  publishCheckedRecord,
  publicationChannels,
  type PuniRecordPublicationSdk,
} from './record-publication';
import { type PuniWorkflowSdkCall, lastValueChannel, requireKept } from './closing';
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

/** A build review checks the revision and discovery limit returned by review start. Proof tests
 * run in the reviewed checkout, and publication uses the records default branch. */
export type PuniReviewSdk = PuniFindingsSdk &
  PuniStressSdk &
  PuniRecordPublicationSdk & {
    readonly testRuns: PuniTestRuns;
    readonly burokrat: {
      readonly review: { readonly next: PuniWorkflowSdkCall<{ readonly state: string }, unknown> };
    };
    readonly reviewTemplates: {
      load(
        ...args: Parameters<PuniReviewTemplates['load']>
      ): Pick<ReturnType<PuniReviewTemplates['load']>, 'criteria'>;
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
  ...publicationChannels,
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
  if (given('runs') && given('request'))
    return 'the input runs is in the request file, as maxRuns, not an input';
  const identity = inputs['build-settings'];
  if (identity !== undefined) {
    if (!/^[a-f0-9]{64}$/u.test(identity)) return 'build-settings needs the pinned build digest';
    if (!inputs['instruction']?.includes(identity))
      return 'the instruction must identify the requested build settings';
    if (!given('runs') || !given('template') || isStress(inputs))
      return 'build-settings needs a code review template, revision and explicit runs';
    if (['request', 'min-impact', 'min-confidence', 'resolve'].some(given))
      return 'a build review requires all findings';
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
  if (!isStress(inputs) && !given('journal'))
    return 'the input journal is missing, which a code review needs';
  const missing = ['title', 'topics', 'summary'].find((name) => !given(name));
  return save === 'on' && missing !== undefined
    ? `the input ${missing} is missing, which save=on needs`
    : undefined;
}

export const reviewWorkflow: PuniGraphWorkflow<PuniReviewSdk> = {
  name: 'review',
  description:
    'Review a subject against a template or criteria with fresh agents, and publish the checked record or show the ranked points.',
  inputs: {
    'build-settings': {
      description: 'The request digest supplied by a build for its proving final review.',
      optional: true,
    },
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
    save: {
      description:
        'Publish the checked record to the records default branch with on (the default). Use off for feedback only. Retry a failed publication with workflow next on the same state.',
      optional: true,
    },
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
            const identity = puniInputs['build-settings'];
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
            if (
              identity &&
              (output.commit !== puniInputs['subject'] ||
                output.snapshot !== undefined ||
                output.maxRuns !== runs)
            ) {
              throw new PuniReviewRefused({
                details: {
                  reason: 'the review differs from the requested build revision or discovery limit',
                },
              });
            }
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
          run: async (state, env) => {
            const values = recordValuesOf(state);
            const found = puni.checkoutRegistry.locate(env.workspace.root);
            const repository = recordsRepository(
              puni,
              puni.checkoutRegistry.resolve(found, 'system-records').root,
            );
            const filing = await fileOrAsk<{ readonly path: string; readonly text?: string }>(
              async () => {
                if (!isStress(state.puniInputs)) {
                  return puni.burokrat.review.file({
                    input: {
                      state: state.puniInputs['journal'] ?? '',
                      ...values,
                      destination: 'publication',
                      completed: {
                        runs: state.added,
                        findings: findingsOf(state.points),
                        points: state.points,
                      },
                    },
                    env,
                  });
                }
                const body = stressBody(
                  values.title,
                  requireKept(state.subject, 'research subject'),
                  requireKept(state.report, 'research report draft'),
                  state.points,
                  requireKept(env.run, 'run').runId,
                );
                return fileStressRecord(puni, values, body, env);
              },
            );
            if (filing.filed === undefined) return filing;
            const { text, ...filed } = filing.filed;
            return {
              filed,
              recordText: requireKept(text, 'filed record contents'),
              repository,
              unfiled: undefined,
            };
          },
        }),
      )
      .addNode(...verification.verify)
      .addNode(...verification.verified)
      .addNode(...createRecordTask<Shape>())
      .addNode(
        ...createTask<Shape, Update>('check', {
          run: (state, env) => checkSavedRecord(puni, state, env),
        }),
      )
      .addNode(
        ...createTask<Shape, Update>('publish', {
          visits: 2,
          run: (state, env) => publishCheckedRecord(puni, state, env),
        }),
      )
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
      .addEdge('check', 'publish')
      .addConditionalEdges(
        'publish',
        ({ published }) => (published === undefined ? 'check' : END),
        ['check', END],
      );
  },
};
