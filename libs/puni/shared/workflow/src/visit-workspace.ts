import type { PuniAdapterRoundOutcome, PuniAgentProfile, PuniExecutionKey } from './agent-port';
import type { PuniRoundContext } from './agent-rounds';
import type { PuniScratch, PuniTestRuns, PuniTestSource, PuniTreeDifference } from './contract';
import { PuniWorkflowStateFailed } from './failures';
import { entryOf, type PuniRoundJournalEntry } from './round-entry';
import { leaseLost } from './round-lookups';

/** A scratch of `source` that `scratches` opens for each visit's round; see {@link PuniRoundContext}. */
export interface PuniVisitWorkspace {
  readonly scratches: Pick<PuniTestRuns, 'openScratch' | 'differences' | 'closeScratch'>;
  readonly source: PuniTestSource;
}

// Where a performed round works: its run's sandbox, or its visit's scratch.
interface PuniRoundWorkspace {
  readonly context: PuniRoundContext;
  readonly profile: PuniAgentProfile;
  readonly journalled: { readonly scratch?: PuniScratch };
  differencesAfter(
    outcome: PuniAdapterRoundOutcome,
  ): Promise<readonly PuniTreeDifference[] | undefined>;
  closeAfter(outcome: PuniAdapterRoundOutcome): Promise<void>;
}

// Adopts `journalled`, the scratch of the try it continues, rather than opening another.
export async function openRoundWorkspace(
  context: PuniRoundContext,
  profile: PuniAgentProfile,
  journalled: PuniScratch | undefined,
): Promise<PuniRoundWorkspace> {
  const { visit } = context;
  if (visit === undefined) {
    return {
      context,
      profile,
      journalled: {},
      differencesAfter: () => Promise.resolve(undefined),
      closeAfter: () => Promise.resolve(),
    };
  }
  const scratch = journalled ?? (await visit.scratches.openScratch(visit.source));
  return {
    context: {
      ...context,
      workspace: {
        kind: 'worktree',
        directory: scratch.directory,
        environment: context.workspace.environment,
      },
      inSandbox: (work) => work(),
    },
    profile: {
      ...profile,
      permissions: { ...profile.permissions, push: 'forbidden', pullRequest: 'forbidden' },
    },
    journalled: { scratch },
    differencesAfter: (outcome) =>
      outcome.kind === 'replied'
        ? visit.scratches.differences(scratch)
        : Promise.resolve(undefined),
    closeAfter: (outcome) =>
      outcome.kind === 'cancelled' ? Promise.resolve() : visit.scratches.closeScratch(scratch),
  };
}

export interface PuniHandedOutVisit {
  readonly scratch: PuniScratch;
  // Read from the scratch once and journalled; read from the journal on a replay.
  journalDifferences(): Promise<readonly PuniTreeDifference[]>;
  // Journalled as closed first, so a replay never closes it twice, and is left behind if the host goes down.
  close(): Promise<void>;
}

// The scratch the handed-out try at `executionKey` journals, else one opened and journalled.
export async function openHandedOutVisit(
  context: PuniRoundContext,
  visit: PuniVisitWorkspace,
  executionKey: PuniExecutionKey,
): Promise<PuniHandedOutVisit> {
  const { runId, journal, holder } = context;
  const last = (await journal.tries(runId, executionKey)).at(-1);
  const journalled = entryOf(last);
  if (last === undefined || journalled?.decision !== 'handOut') {
    throw new PuniWorkflowStateFailed({
      details: {
        reason: `the round ${executionKey} was handed out with no handed-out try journalled`,
      },
    });
  }
  const { tryNumber } = last;
  let entry: PuniRoundJournalEntry = journalled;
  const write = async (next: PuniRoundJournalEntry) => {
    const written = await journal.write(runId, { executionKey, tryNumber, entry: next, holder });
    if (!written) leaseLost();
    entry = next;
  };
  let { scratch } = entry;
  if (scratch === undefined) {
    const opened = await visit.scratches.openScratch(visit.source);
    try {
      await write({ ...entry, scratch: opened });
    } catch (cause) {
      await visit.scratches.closeScratch(opened);
      throw cause;
    }
    scratch = opened;
  }
  const kept = scratch;
  return {
    scratch: kept,
    async journalDifferences() {
      if (entry.differences !== undefined) return entry.differences;
      const differences = await visit.scratches.differences(kept);
      await write({ ...entry, differences });
      return differences;
    },
    async close() {
      if (entry.scratchClosedAt !== undefined) return;
      await write({ ...entry, scratchClosedAt: context.now() });
      await visit.scratches.closeScratch(kept);
    },
  };
}
