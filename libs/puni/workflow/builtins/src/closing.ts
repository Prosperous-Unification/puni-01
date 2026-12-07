import { Annotation } from '@langchain/langgraph';
import type { PuniRuleFinding } from '@puni-monorepo/shared-failures';
import type { PuniPlanningLook, PuniPlanningRunRepositories } from '@puni-monorepo/shared-planning';
import type {
  PuniPublishOutcome,
  PuniRecordCandidate,
  PuniRecordFileInput,
  PuniRunFiling,
  PuniRecordsRepository,
} from '@puni-monorepo/shared-records';
import type { PuniServiceCallEnv, PuniServiceCall } from '@puni-monorepo/shared-service';
import {
  blockTask,
  type PuniGraphTask,
  type PuniGraphChannelsState,
  runTask,
} from '@puni-monorepo/shared-workflow';

/** One SDK call as a workflow sees it: its bag in, its output out. */
export type PuniWorkflowSdkCall<Input, Output> = (
  call: PuniServiceCall<Input>,
) => Promise<{ readonly output: Output }>;

/** What the records check found, as much of each finding as the closing reports. */
export type PuniCandidateCheckFinding = Pick<PuniRuleFinding, 'path' | 'message'>;

/** The part of the `puni.*` SDK {@link closingTasks} calls. */
export interface PuniClosingSdk {
  readonly navigator: {
    readonly planning: {
      readonly look: PuniWorkflowSdkCall<
        {
          readonly repositories: PuniPlanningRunRepositories;
          readonly commit: string;
          readonly branches?: boolean;
        },
        PuniPlanningLook
      >;
    };
  };
  readonly burokrat: {
    readonly record: {
      readonly file: PuniWorkflowSdkCall<PuniRecordFileInput, PuniRecordCandidate>;
      readonly check: PuniWorkflowSdkCall<
        PuniRecordCandidate,
        {
          readonly blocks: readonly PuniCandidateCheckFinding[];
          readonly others: readonly PuniCandidateCheckFinding[];
        }
      >;
      readonly publish: PuniWorkflowSdkCall<PuniRecordCandidate, PuniPublishOutcome>;
    };
  };
}

/** The record a run published: what its answer says. */
export interface PuniPublishedRecord {
  readonly path: string;
  readonly outcome: 'filed' | 'conflict';
  readonly conflicts: readonly string[];
  readonly predecessors: readonly string[];
  readonly commit: string;
  readonly branch: string;
  readonly checkout: 'forwarded' | 'kept';
  readonly notes: readonly string[];
}

/** A channel whose last value wins. */
export const lastValueChannel = <Value>() =>
  Annotation<Value | undefined>({ reducer: (_, next) => next, default: () => undefined });

/** The channels of a workflow that files a record: its repositories, what it files, the candidate commit, what the check found beside it and the published record. */
export const closingChannels = {
  repositories: lastValueChannel<PuniPlanningRunRepositories>(),
  filing: lastValueChannel<PuniRunFiling>(),
  candidate: lastValueChannel<PuniRecordCandidate>(),
  alsoFound: lastValueChannel<readonly PuniCandidateCheckFinding[]>(),
  published: lastValueChannel<PuniPublishedRecord>(),
};

/** The part of a state {@link closingChannels} gives. */
export interface PuniClosingState extends PuniGraphChannelsState {
  readonly repositories?: PuniPlanningRunRepositories | undefined;
  readonly filing?: PuniRunFiling | undefined;
  readonly candidate?: PuniRecordCandidate | undefined;
  readonly published?: PuniPublishedRecord | undefined;
}

/** What the nodes of {@link closingTasks} write. */
interface ClosingUpdate {
  readonly candidate?: PuniRecordCandidate;
  readonly alsoFound?: readonly PuniCandidateCheckFinding[];
  readonly published?: PuniPublishedRecord;
}

/** The records repository of `repositories` as the services that file records know it. */
export function filedIn({ records }: PuniPlanningRunRepositories): PuniRecordsRepository {
  const { root, remote, branch, destination } = records;
  return { root, remote, branch, destination };
}

/** `value`, which a node before this one must have kept. */
export function requireKept<Value>(value: Value | undefined, name: string): Value {
  if (value === undefined) throw new Error(`the run kept no ${name}`);
  return value;
}

/**
 * The nodes `file`, `check` and `publish`, and where `publish` goes: they file what `filing` holds as
 * a commit, check that commit and push exactly it. Every one refuses a checkout of other repositories
 * than the run is pinned to.
 *
 * A remote that moved goes back to `file`, at most `retries` times in one step of the run; then
 * `publish` is blocked, and the next step files again and tries as often. A step that begins at
 * `check` files again first too, since what blocked it may have been mended on the remote.
 *
 * Call it inside `build`, which the engine calls anew for each step: what it counts is that step's.
 * The workflow enters at `file` and draws the edges `file` to `check` and `check` to `publish`.
 */
export function closingTasks<State extends PuniClosingState>(
  puni: PuniClosingSdk,
  spec: { readonly retries: (state: State) => number; readonly end: string },
): {
  readonly file: PuniGraphTask<State, ClosingUpdate>;
  readonly check: PuniGraphTask<State, ClosingUpdate>;
  readonly publish: PuniGraphTask<State, ClosingUpdate>;
  readonly routePublished: (state: PuniClosingState) => string;
  readonly publishTargets: string[];
} {
  let hasFiled = false;
  let moves = 0;
  const look = ({ repositories, filing }: State, env: PuniServiceCallEnv, branches: boolean) =>
    puni.navigator.planning.look({
      input: {
        repositories: requireKept(repositories, 'repositories'),
        commit: requireKept(filing, 'filing').commit,
        branches,
      },
      env,
    });
  const file = async (
    { repositories, filing }: State,
    env: PuniServiceCallEnv,
  ): Promise<PuniRecordCandidate> => {
    const repository = filedIn(requireKept(repositories, 'repositories'));
    const { output } = await puni.burokrat.record.file({
      input: { ...requireKept(filing, 'filing'), repository },
      env,
    });
    hasFiled = true;
    return output;
  };
  return {
    file: runTask<State, ClosingUpdate>('file', {
      run: async (state, env) => {
        await look(state, env, true);
        return { candidate: await file(state, env) };
      },
    }),
    check: runTask<State, ClosingUpdate>('check', {
      run: async (state, env) => {
        await look(state, env, false);
        const candidate = hasFiled
          ? requireKept(state.candidate, 'candidate')
          : await file(state, env);
        const { output } = await puni.burokrat.record.check({ input: candidate, env });
        if (output.blocks.length > 0) {
          const found = output.blocks.map(({ path, message }) => `${path} ${message}`).join('; ');
          blockTask(`the records check of ${candidate.record.path} found: ${found}`);
        }
        return { candidate, alsoFound: output.others };
      },
    }),
    publish: runTask<State, ClosingUpdate>('publish', {
      run: async (state, env) => {
        await look(state, env, false);
        const candidate = requireKept(state.candidate, 'candidate');
        const { output } = await puni.burokrat.record.publish({ input: candidate, env });
        if (output.kind === 'moved') {
          const retries = spec.retries(state);
          if (hasFiled && moves >= retries) {
            blockTask(
              `the remote moved while ${candidate.record.path} was published, after ${String(retries)} retries; run next to try again`,
            );
          }
          if (hasFiled) moves += 1;
          return {};
        }
        const { commit, branch, checkout, notes } = output;
        const { outcome, conflicts, predecessors, record } = candidate;
        return {
          published: {
            path: candidate.path ?? record.path,
            outcome,
            conflicts,
            predecessors,
            commit,
            branch,
            checkout,
            notes,
          },
        };
      },
    }),
    routePublished: ({ published }) => (published === undefined ? 'file' : spec.end),
    publishTargets: ['file', spec.end],
  };
}
