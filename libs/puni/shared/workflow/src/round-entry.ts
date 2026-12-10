import { isRecord } from '@puni-monorepo/shared-checkout';
import type { PuniServiceCallActor } from '@puni-monorepo/shared-service';
import type {
  PuniAgentProfile,
  PuniConversationId,
  PuniAdapterRoundOutcome,
  PuniSessionHandle,
} from './agent-port';
import type {
  PuniJournalledRoundTry,
  PuniOpenedPullRequest,
  PuniPushedRef,
  PuniRemoteTips,
  PuniScratch,
  PuniTreeDifference,
} from './contract';

export interface PuniRoundJournalEntry {
  readonly decision: 'handOut' | 'perform';
  readonly task: string;
  readonly host: string;
  readonly actor: PuniServiceCallActor;
  readonly startedAt: string;
  readonly profile?: PuniAgentProfile | undefined;
  readonly digest?: string | undefined;
  readonly conversation?: PuniConversationId | undefined;
  readonly session?: PuniSessionHandle | undefined;
  readonly pid?: number | undefined;
  readonly pidIdentity?: string | undefined;
  readonly endedAt?: string | undefined;
  readonly outcome?: PuniAdapterRoundOutcome | undefined;
  readonly remoteTips?: PuniRemoteTips | undefined;
  readonly pushes?: readonly PuniPushedRef[] | undefined;
  readonly pullRequests?: readonly PuniOpenedPullRequest[] | 'unobserved' | undefined;
  readonly scratch?: PuniScratch | undefined;
  readonly differences?: readonly PuniTreeDifference[] | undefined;
  readonly scratchClosedAt?: string | undefined;
}

export function entryOf(
  round: PuniJournalledRoundTry | undefined,
): PuniRoundJournalEntry | undefined {
  const entry = round?.entry;
  return isRoundEntry(entry) ? entry : undefined;
}

/** The journal keeps only what puni wrote, so only its decision, task, host, actor and start are checked. */
function isRoundEntry(value: unknown): value is PuniRoundJournalEntry {
  return (
    isRecord(value) &&
    (value['decision'] === 'handOut' || value['decision'] === 'perform') &&
    typeof value['task'] === 'string' &&
    typeof value['host'] === 'string' &&
    isRecord(value['actor']) &&
    typeof value['startedAt'] === 'string'
  );
}
