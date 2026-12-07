import { Annotation } from '@langchain/langgraph';
import type {
  PuniResolvedPlanningSettings,
  PuniAcceptanceSettings,
} from '@puni-monorepo/shared-planning';
import type {
  PuniInspectionDocument,
  PuniIntentDocument,
  PuniPlanDocument,
  PuniPlanForm2,
  PuniRecordRef,
} from '@puni-monorepo/shared-records';
import type { PuniServiceCallEnv, PuniServiceCall } from '@puni-monorepo/shared-service';
import {
  blockTask,
  type PuniGraphTask,
  type PuniGraphChannelsState,
  runTask,
} from '@puni-monorepo/shared-workflow';

/** One SDK call as a workflow sees it: its bag in, its output out. */
type Call<Input, Output> = (call: PuniServiceCall<Input>) => Promise<{ readonly output: Output }>;

/** One repository a run is pinned to. */
interface RunRepository {
  readonly root: string;
  readonly remote: string;
  readonly url: string;
  readonly branch: string;
}

/** The two repositories a run is pinned to. */
export interface PuniClosingRunRepositories {
  readonly state: RunRepository;
  readonly records: RunRepository & { readonly destination: string };
}

/** The checkout as a run finds it, once its repositories are those it is pinned to. */
export interface PuniRunLook {
  readonly head: string;
  readonly tree: string;
  readonly missing: readonly string[];
}

/** What a run is pinned to when it starts, for a workflow with `Settings`. */
export type PuniPinCall<Settings extends PuniAcceptanceSettings> = Call<
  { readonly settings?: string | undefined; readonly set?: string | undefined },
  {
    readonly commit: string;
    readonly tree: string;
    readonly repositories: PuniClosingRunRepositories;
    readonly settings: PuniResolvedPlanningSettings<Settings>;
  }
>;

/** What a run files, frozen by the judge of its last reply: an inspection, an intent, or a plan of form 1 or 2. */
export interface PuniRunFiling {
  readonly date: string;
  /** When it was frozen, as an ISO time; none in a run that froze it before it was kept. */
  readonly at?: string | undefined;
  readonly title: string;
  readonly topics: string;
  readonly summary: string;
  readonly commit: string;
  readonly body: string;
  readonly document: PuniInspectionDocument | PuniIntentDocument | PuniPlanDocument | PuniPlanForm2;
  readonly predecessors: readonly PuniRecordRef[];
}

/** The records repository as the candidate services know it. */
export type PuniFiledIn = Omit<PuniClosingRunRepositories['records'], 'url'>;

/** The commit that files a run's record. */
export interface PuniRunCandidate {
  readonly outcome: 'filed' | 'conflict';
  readonly conflicts: readonly string[];
  readonly repository: PuniFiledIn;
  readonly run: string;
  readonly base: string;
  readonly commit: string;
  readonly record: PuniRecordRef;
  /** Where the record lies; none in a run that made its candidate before it was kept. */
  readonly path?: string | undefined;
  readonly predecessors: readonly string[];
  readonly inputs: readonly string[];
}

/** What the records check found. */
export interface PuniCandidateCheckFinding {
  readonly path: string;
  readonly message: string;
}

/** The part of the `puni.*` SDK {@link closingTasks} calls. */
export interface PuniClosingSdk {
  readonly navigator: {
    readonly planning: {
      readonly look: Call<
        {
          readonly repositories: PuniClosingRunRepositories;
          readonly commit: string;
          readonly branches?: boolean;
        },
        PuniRunLook
      >;
    };
  };
  readonly burokrat: {
    readonly record: {
      readonly file: Call<PuniRunFiling & { readonly repository: PuniFiledIn }, PuniRunCandidate>;
      readonly check: Call<
        PuniRunCandidate,
        {
          readonly blocks: readonly PuniCandidateCheckFinding[];
          readonly others: readonly PuniCandidateCheckFinding[];
        }
      >;
      readonly publish: Call<
        PuniRunCandidate,
        | { readonly kind: 'moved' }
        | {
            readonly kind: 'published';
            readonly commit: string;
            readonly branch: string;
            readonly checkout: 'forwarded' | 'kept';
            readonly notes: readonly string[];
          }
      >;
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
  repositories: lastValueChannel<PuniClosingRunRepositories>(),
  filing: lastValueChannel<PuniRunFiling>(),
  candidate: lastValueChannel<PuniRunCandidate>(),
  alsoFound: lastValueChannel<readonly PuniCandidateCheckFinding[]>(),
  published: lastValueChannel<PuniPublishedRecord>(),
};

/** The part of a state {@link closingChannels} gives. */
export interface PuniClosingState extends PuniGraphChannelsState {
  readonly repositories?: PuniClosingRunRepositories | undefined;
  readonly filing?: PuniRunFiling | undefined;
  readonly candidate?: PuniRunCandidate | undefined;
  readonly published?: PuniPublishedRecord | undefined;
}

/** What the nodes of {@link closingTasks} write. */
interface ClosingUpdate {
  readonly candidate?: PuniRunCandidate;
  readonly alsoFound?: readonly PuniCandidateCheckFinding[];
  readonly published?: PuniPublishedRecord;
}

/** The records repository of `repositories` as the services that file records know it. */
export function filedIn({ records }: PuniClosingRunRepositories): PuniFiledIn {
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
  ): Promise<PuniRunCandidate> => {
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
