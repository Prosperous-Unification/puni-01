import type { ResolvedSettings, WithAcceptance } from '@puni-monorepo/shared-planning';
import { leakIn } from '@puni-monorepo/shared-points';
import { type RecordRef, withoutPlanNumbers } from '@puni-monorepo/shared-records';
import type { Env, ServiceCall } from '@puni-monorepo/shared-service';
import { type FiledIn, filedIn, kept, type PinCall, type RunRepositories } from './closing';
import type { Drafted, DraftingNext, DraftingState } from './drafting';
import { hostRoots } from './reply-round';

/** A record, as the records remote holds it; without a document where it holds no data. */
export interface HeldRecord {
  readonly ref: RecordRef;
  readonly document?: unknown;
}

/** The record a document is made from, and the plans it claims. */
export interface InputRecord extends HeldRecord {
  readonly document: unknown;
  readonly claims: readonly HeldRecord[];
}

/** The part of the `puni.*` SDK that reads the record a document is made from. */
export interface InputSdk {
  readonly burokrat: {
    readonly record: {
      readonly input: (
        call: ServiceCall<{
          readonly repository: FiledIn;
          readonly run: string;
          readonly kind: 'inspection' | 'intent';
          readonly path: string;
        }>,
      ) => Promise<{ readonly output: InputRecord }>;
    };
  };
}

/** What a document is started with. */
export interface DraftingStart<Settings extends WithAcceptance> {
  readonly run: { readonly id: string; readonly startedAt: string };
  readonly from: InputRecord;
  readonly settings: ResolvedSettings<Settings>;
  /** Where the run's records are, for calls about them. */
  readonly place: { readonly repository: FiledIn; readonly run: string };
}

/** What a node `context` keeps. */
interface ContextUpdate<Kept extends Drafted, Node extends string> {
  readonly repositories: RunRepositories;
  readonly commit: string;
  readonly predecessors: readonly RecordRef[];
  readonly drafted: Kept;
  readonly next: DraftingNext<Node>;
  readonly reachedAt: string;
}

/**
 * What the node `context` of a workflow that drafts a document does: pins what the run works for and
 * its settings, reads the record the input named `from` gives the path of, which must be one to build
 * on, and has `start` make the document. One that would hold what no record may is refused.
 */
export async function pinDrafting<
  Kept extends Drafted,
  Node extends string,
  Settings extends WithAcceptance,
>(
  puni: InputSdk,
  {
    pin,
    from,
    start,
  }: {
    readonly pin: PinCall<Settings>;
    readonly from: 'inspection' | 'intent';
    readonly start: (
      given: DraftingStart<Settings>,
      env: Env,
    ) => Promise<{
      readonly drafted: Kept;
      readonly next: DraftingNext<Node>;
      readonly predecessors: readonly RecordRef[];
      readonly startedAt: string;
    }>;
  },
  { puniInputs }: DraftingState<Kept, Node>,
  env: Env,
): Promise<ContextUpdate<Kept, Node>> {
  const { runId, startedAt } = kept(env.run, 'run in its env');
  const { output: pinned } = await pin({
    input: { settings: puniInputs['settings'], set: puniInputs['set'] },
    env,
  });
  const { commit, repositories, settings } = pinned;
  const place = { repository: filedIn(repositories), run: runId };
  const path = puniInputs[from] ?? '';
  const { output: record } = await puni.burokrat.record.input({
    input: { ...place, kind: from, path },
    env,
  });
  const run = { id: runId, startedAt };
  const started = await start({ run, from: record, settings, place }, env);
  const checked = withoutPlanNumbers(started.drafted);
  const leak = leakIn({ checked }, hostRoots(repositories, env));
  if (leak !== undefined) throw new Error(`the inputs cannot be kept: ${leak.problem}`);
  const { drafted, next, predecessors, startedAt: reachedAt } = started;
  return { repositories, commit, predecessors, drafted, next, reachedAt };
}
