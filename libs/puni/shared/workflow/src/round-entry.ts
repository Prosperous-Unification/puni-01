import { isRecord } from '@puni-monorepo/shared-checkout';
import type { Actor } from '@puni-monorepo/shared-service';
import type { AgentProfile, ConversationId, RoundOutcome, SessionHandle } from './agent-port';
import type { JournalledRound, OpenedPullRequest, PushedRef, RemoteTips } from './contract';

/**
 * A round's row in the journal, as JSON: whether the round was handed out or performed, with the
 * profile as resolved and its digest, the task, who performed it on which host, the conversation
 * and the agent's session in it, the agent's process, when it began and ended, and how; the tips
 * of the sandbox's remotes before it ran, and the pushes and pull requests it made.
 */
export interface RoundEntry {
  readonly decision: 'handOut' | 'perform';
  readonly task: string;
  readonly host: string;
  readonly actor: Actor;
  readonly startedAt: string;
  readonly profile?: AgentProfile | undefined;
  readonly digest?: string | undefined;
  readonly conversation?: ConversationId | undefined;
  readonly session?: SessionHandle | undefined;
  readonly pid?: number | undefined;
  /** What told the process `pid` apart when it was kept (see `ProcessStopper.identify`). */
  readonly pidIdentity?: string | undefined;
  readonly endedAt?: string | undefined;
  readonly outcome?: RoundOutcome | undefined;
  readonly remoteTips?: RemoteTips | undefined;
  readonly pushes?: readonly PushedRef[] | undefined;
  readonly pullRequests?: readonly OpenedPullRequest[] | 'unobserved' | undefined;
}

/** The entry `round` holds, or `undefined` when it is not a {@link RoundEntry}. */
export function entryOf(round: JournalledRound | undefined): RoundEntry | undefined {
  const entry = round?.entry;
  return isRoundEntry(entry) ? entry : undefined;
}

/**
 * Whether `value` is a {@link RoundEntry}: the journal keeps only what puni wrote, so its
 * decision, task, host, actor and start are checked and the rest is taken as written.
 */
function isRoundEntry(value: unknown): value is RoundEntry {
  return (
    isRecord(value) &&
    (value['decision'] === 'handOut' || value['decision'] === 'perform') &&
    typeof value['task'] === 'string' &&
    typeof value['host'] === 'string' &&
    isRecord(value['actor']) &&
    typeof value['startedAt'] === 'string'
  );
}
