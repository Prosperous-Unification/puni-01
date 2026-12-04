import type { LangGraphRunnableConfig } from '@langchain/langgraph';
import { isRecord } from '@puni-monorepo/shared-checkout';
import type { Actor, SecretRef } from '@puni-monorepo/shared-service';
import {
  conversationOpenedBy,
  isExecutionKey,
  type AgentAdapter,
  type AgentAdapterEntry,
  type AgentProfile,
  type Conversation,
  type ConversationId,
  type ExecutionKey,
  type Impediment,
  type JsonSchema,
  type ObservedLogin,
  type ProfileChoice,
  type ProfileHint,
  type RoundAsk,
  type RoundOutcome,
  type RoundProgress,
  type SessionHandle,
  type TaskPin,
} from './agent-port';
import { type ProfilesFile, profileNameFor, resolveProfile } from './agent-profiles';
import type {
  JournalledRound,
  OpenedPullRequest,
  PerformanceLog,
  ProcessStopper,
  PushedRef,
  RemoteTips,
  RoundJournal,
  RoundSlots,
  RunSandboxes,
  SandboxKind,
} from './contract';
import { ambientFor, breachOf, logLine, runAdapter, takeSlot, withLogin } from './round-guards';

/** The key of a step's {@link RoundContext} in LangGraph's `configurable`, set by the engine. */
export const roundsKey = 'puni_rounds';

/**
 * What a step gives the rounds of its agent tasks: the run, the lease holder its journal writes
 * are made under, the run's profile choice, the host's profiles and adapters, the run's workspace,
 * the host's ambient variables, who performs the step on which host, the host's sandboxes, login
 * slots, log of rounds and process stopper, its clock, where progress goes, how a profile's secret
 * is resolved for one round, and the lock that has rounds of one sandbox take turns.
 */
export interface RoundContext {
  readonly runId: string;
  readonly holder: string;
  readonly journal: RoundJournal;
  readonly choice: ProfileChoice | undefined;
  readonly profiles: ProfilesFile;
  readonly adapters: readonly AgentAdapterEntry[];
  readonly workspace: {
    readonly kind: SandboxKind;
    readonly directory: string;
    readonly environment: Readonly<Record<string, string>>;
  };
  readonly ambient: Readonly<Record<string, string>>;
  readonly host: string;
  readonly actor: Actor;
  readonly sandboxes: RunSandboxes;
  readonly slots: RoundSlots;
  readonly log: PerformanceLog;
  readonly stopper: ProcessStopper;
  now(): string;
  observe(event: { readonly task: string } & RoundProgress): void;
  resolveSecret(ref: SecretRef): Promise<{ readonly value: string; release(): Promise<void> }>;
  /** Runs `work` once no other round of the step works in the run's sandbox. */
  inSandbox<Value>(work: () => Promise<Value>): Promise<Value>;
}

/** The {@link RoundContext} of the step running a node, or `undefined` outside puni's engine. */
export function roundContextOf(config: LangGraphRunnableConfig): RoundContext | undefined {
  const context: unknown = config.configurable?.[roundsKey];
  return isRoundContext(context) ? context : undefined;
}

/** Whether `value` is a {@link RoundContext}, as the engine sets it in `configurable`. */
function isRoundContext(value: unknown): value is RoundContext {
  return (
    isRecord(value) &&
    typeof value['runId'] === 'string' &&
    typeof value['holder'] === 'string' &&
    isRecord(value['journal'])
  );
}

/** The execution key of the node `config` runs, refused when LangGraph gives none. */
export function executionKeyOf(config: LangGraphRunnableConfig): ExecutionKey {
  const info: unknown = 'executionInfo' in config ? config.executionInfo : undefined;
  const key: unknown = isRecord(info) ? info['taskId'] : undefined;
  if (!isExecutionKey(key)) {
    throw new Error("LangGraph gave the node no execution key; run it through puni's engine");
  }
  return key;
}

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
  /** What told the process `pid` apart when it was kept (see {@link ProcessStopper.identify}). */
  readonly pidIdentity?: string | undefined;
  readonly endedAt?: string | undefined;
  readonly outcome?: RoundOutcome | undefined;
  readonly remoteTips?: RemoteTips | undefined;
  readonly pushes?: readonly PushedRef[] | undefined;
  readonly pullRequests?: readonly OpenedPullRequest[] | 'unobserved' | undefined;
}

/** The entry `round` holds, or `undefined` when it is not a {@link RoundEntry}. */
function entryOf(round: JournalledRound | undefined): RoundEntry | undefined {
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

/** How a round is decided: handed out, performed with a profile and its adapter, or blocked. */
export type RoundDecision =
  | { readonly kind: 'handOut' }
  | {
      readonly kind: 'perform';
      readonly profile: AgentProfile;
      readonly adapter: AgentAdapter;
      readonly digest: string;
    }
  | { readonly kind: 'blocked'; readonly by: Impediment };

/** The step lost its lease while a round ran: nothing more of it is written. */
function leaseLost(): never {
  throw new Error('the step no longer holds its run, so it stopped the round');
}

/**
 * Decides round `executionKey` of `task`. A round handed out keeps that decision on every replay,
 * so a reply resumes it; one performed keeps its profile while its last try is unfinished or ended
 * with an answer, so a replay adopts or reuses it. After a try ended `blocked`, `failed` or
 * `timedOut` the round is decided again, from the run's profiles as they are now, so a changed
 * profile or a run's `--no-profile` takes effect on the next step. A task pinned `handOut`, or one whose refusals ran out, is handed out; otherwise the
 * run's profile for the task's `hint` performs it, or with none it is handed out, unless it is
 * pinned `perform`, which blocks it naming the missing profile. A profile that cannot be used
 * blocks it naming why. The decision is journalled before anything is done.
 */
export async function decideRound(
  context: RoundContext,
  round: {
    readonly task: string;
    readonly executionKey: ExecutionKey;
    readonly pin: TaskPin | undefined;
    readonly hint: ProfileHint | undefined;
    readonly handOutNow: boolean;
  },
): Promise<RoundDecision> {
  const { runId, journal, holder } = context;
  const tries = await journal.tries(runId, round.executionKey);
  const last = tries.at(-1);
  const decided = entryOf(last);
  if (decided?.decision === 'handOut') return { kind: 'handOut' };
  const settled = last === undefined ? undefined : outcomeOf(last);
  const retry =
    settled?.kind === 'blocked' || settled?.kind === 'failed' || settled?.kind === 'timedOut';
  if (decided?.decision === 'perform' && decided.profile !== undefined && !retry) {
    const adapter = await adapterOf(context, decided.profile);
    if ('blocked' in adapter) return { kind: 'blocked', by: adapter.blocked };
    return {
      kind: 'perform',
      profile: decided.profile,
      adapter: adapter.adapter,
      digest: decided.digest ?? '',
    };
  }
  const handOut = async (): Promise<RoundDecision> => {
    const began = await journal.begin(
      runId,
      round.executionKey,
      (last?.tryNumber ?? 0) + 1,
      entry(context, round.task, 'handOut'),
      holder,
    );
    if (!began) leaseLost();
    return { kind: 'handOut' };
  };
  if (round.pin === 'handOut' || round.handOutNow) return handOut();
  const name = profileNameFor(context.choice, round.hint, context.profiles.hints);
  if (name === undefined) {
    return round.pin === 'perform'
      ? {
          kind: 'blocked',
          by: {
            kind: 'profile',
            task: round.task,
            problem: 'the task is pinned to be performed, and the run chose no profile',
          },
        }
      : handOut();
  }
  const resolved = await resolveProfile(name, context.profiles, context.adapters, round.task);
  if ('blocked' in resolved) return { kind: 'blocked', by: resolved.blocked };
  return { kind: 'perform', ...resolved.resolved };
}

/** The adapter `profile` names among the host's, or what stops it loading. */
async function adapterOf(
  context: RoundContext,
  profile: AgentProfile,
): Promise<{ readonly adapter: AgentAdapter } | { readonly blocked: Impediment }> {
  const { strategy, agent } = profile.agent;
  const entry = context.adapters.find(
    (candidate) => candidate.strategy === strategy && candidate.agent === agent,
  );
  if (entry === undefined) return { blocked: { kind: 'adapter', strategy, agent } };
  try {
    return { adapter: await entry.load() };
  } catch {
    return { blocked: { kind: 'adapter', strategy, agent } };
  }
}

/** A new entry of `task` decided `decision`, begun now by the step's actor on its host. */
function entry(context: RoundContext, task: string, decision: RoundEntry['decision']): RoundEntry {
  return { decision, task, host: context.host, actor: context.actor, startedAt: context.now() };
}

/** The outcome a finished try ended with, or `undefined` for one still open. */
function outcomeOf(round: JournalledRound): RoundOutcome | undefined {
  return round.finished ? entryOf(round)?.outcome : undefined;
}

/**
 * The conversation round `executionKey` continues: the latest session on this host of the
 * conversation `id`, under the same agent, or a new one opened by this round.
 */
async function conversationOf(
  context: RoundContext,
  profile: AgentProfile,
  id: ConversationId | undefined,
  executionKey: ExecutionKey,
): Promise<Conversation> {
  if (id !== undefined) {
    const rounds = await context.journal.list(context.runId);
    const session = rounds
      .map(entryOf)
      .filter(
        (candidate) =>
          candidate?.conversation === id &&
          candidate.session !== undefined &&
          candidate.host === context.host &&
          candidate.profile?.agent.strategy === profile.agent.strategy &&
          candidate.profile.agent.agent === profile.agent.agent,
      )
      .at(-1)?.session;
    if (session !== undefined) return { kind: 'continuing', id, session };
  }
  return { kind: 'opening', id: conversationOpenedBy(executionKey) };
}

/**
 * Performs round `executionKey` of a task decided to be performed: a try the journal finished
 * with a reply is answered again without performing; an unfinished one is adopted on this host,
 * asking for its final reply, and blocks naming its host on another; otherwise a new try begins.
 * The login is observed first and refused when the profile forbids a subscription; the round's
 * secret is resolved for it and released after; the round runs under the step's signal and its
 * own timeout, told apart. Every write is made under the step's lease.
 */
export async function performRound(
  context: RoundContext,
  decision: Extract<RoundDecision, { kind: 'perform' }>,
  round: {
    readonly task: string;
    readonly executionKey: ExecutionKey;
    readonly conversation: ConversationId | undefined;
    readonly ask: RoundAsk;
    readonly instructions: string;
    readonly input: unknown;
    readonly replySchema: JsonSchema;
  },
  signal: AbortSignal,
): Promise<{
  readonly outcome: RoundOutcome;
  readonly conversation: ConversationId;
  readonly tryNumber: number;
}> {
  const { runId, journal, holder } = context;
  const { profile, adapter, digest } = decision;
  const tries = await journal.tries(runId, round.executionKey);
  const last = tries.at(-1);
  const lastEntry = entryOf(last);
  let tryNumber = (last?.tryNumber ?? 0) + 1;
  let ask = round.ask;
  let opened: RoundEntry | undefined;
  if (last !== undefined && lastEntry?.decision === 'perform') {
    const ended = outcomeOf(last);
    if (
      ended?.kind === 'replied' ||
      ended?.kind === 'unreadable' ||
      ended?.kind === 'unsupported'
    ) {
      return {
        outcome: ended,
        conversation: lastEntry.conversation ?? conversationOpenedBy(round.executionKey),
        tryNumber: last.tryNumber,
      };
    }
    if (!last.finished || ended?.kind === 'cancelled') {
      if (lastEntry.host !== context.host) {
        return {
          outcome: { kind: 'blocked', by: { kind: 'host', host: lastEntry.host } },
          conversation: lastEntry.conversation ?? conversationOpenedBy(round.executionKey),
          tryNumber: last.tryNumber,
        };
      }
      tryNumber = last.tryNumber;
      if (lastEntry.session !== undefined) ask = { kind: 'unfinished' };
      opened = lastEntry;
    }
  }
  const conversation =
    opened?.conversation !== undefined && opened.session !== undefined
      ? ({ kind: 'continuing', id: opened.conversation, session: opened.session } as const)
      : await conversationOf(context, profile, round.conversation, round.executionKey);
  let current: RoundEntry = opened ?? {
    ...entry(context, round.task, 'perform'),
    profile,
    digest,
    conversation: conversation.id,
    ...(conversation.kind === 'continuing' ? { session: conversation.session } : {}),
  };
  if (opened === undefined) {
    const began = await journal.begin(runId, round.executionKey, tryNumber, current, holder);
    if (!began) leaseLost();
  }
  const write = async (next: RoundEntry, finished: boolean) => {
    current = next;
    const written = await journal.write(
      runId,
      round.executionKey,
      tryNumber,
      next,
      finished,
      holder,
    );
    if (!written) leaseLost();
  };
  let observedLogin: ObservedLogin | undefined;
  const finish = async (outcome: RoundOutcome) => {
    await write({ ...current, endedAt: context.now(), outcome }, outcome.kind !== 'cancelled');
    await context.log.append(
      logLine(context, current, round.executionKey, tryNumber, 'ended', observedLogin),
    );
    return { outcome, conversation: conversation.id, tryNumber };
  };

  const observed = await adapter.observeLogin(
    profile,
    ambientFor(adapter, profile, context.ambient),
  );
  if (observed.kind === 'observed') observedLogin = observed.login;
  if (observed.kind === 'blocked') return finish({ kind: 'blocked', by: observed.by });
  if (
    observed.login.billing !== 'metered' &&
    profile.permissions.subscriptionLogin === 'forbidden'
  ) {
    return finish({
      kind: 'blocked',
      by: { kind: 'permission', permission: 'subscriptionLogin' },
      receipt: { model: profile.model.model, login: observed.login },
    });
  }

  if (opened?.pid !== undefined && opened.pidIdentity !== undefined) {
    await context.stopper.stop(opened.pid, opened.pidIdentity);
  }
  const slot = await takeSlot(context, profile, signal);
  if (slot === undefined) return finish({ kind: 'cancelled' });
  try {
    return await context.inSandbox(async () => {
      const { directory } = context.workspace;
      const before = current.remoteTips ?? (await context.sandboxes.remoteTips(directory));
      await write({ ...current, remoteTips: before }, false);
      await context.log.append(
        logLine(context, current, round.executionKey, tryNumber, 'began', observed.login),
      );
      const outcome = await runAdapter(context, adapter, profile, signal, {
        executionKey: round.executionKey,
        conversation,
        ask,
        task: round.task,
        instructions: round.instructions,
        input: round.input,
        replySchema: round.replySchema,
        rememberSession: (session) => write({ ...current, session }, false),
        rememberProcess: async (pid) => {
          const pidIdentity = await context.stopper.identify(pid);
          await write({ ...current, pid, pidIdentity }, false);
        },
      });
      const pushes = await context.sandboxes.pushesSince(directory, before);
      const pullRequests =
        pushes.length === 0
          ? []
          : await context.sandboxes.pullRequestsFor(directory, pushes, current.startedAt);
      current = { ...current, pushes, pullRequests: pullRequests ?? 'unobserved' };
      return await finish(
        breachOf(profile, pushes, pullRequests) ?? withLogin(outcome, observed.login),
      );
    });
  } finally {
    await slot();
  }
}

/**
 * One try at a performed round: the strategy, agent, model and effort (the agent's default when
 * absent) it ran with, and the tokens its agent reported, each `missing` where it reported none.
 */
export interface RoundTry {
  readonly strategy: string;
  readonly agent: string;
  readonly model: string;
  readonly effort?: string | undefined;
  readonly tokens: {
    readonly input: number | 'missing';
    readonly output: number | 'missing';
  };
}

/** How a reply was made: handed out, its model unknown, or performed in these tries, oldest first. */
export type ReplyOrigin =
  | { readonly kind: 'handedOut' }
  | { readonly kind: 'performed'; readonly tries: readonly RoundTry[] };

/**
 * The tries at performed round `executionKey`, as the journal keeps them. The model is the one the
 * agent reported, else the profile's.
 */
export async function triesOf(
  context: RoundContext,
  executionKey: ExecutionKey,
): Promise<readonly RoundTry[]> {
  const rounds = await context.journal.tries(context.runId, executionKey);
  return rounds.flatMap((round): readonly RoundTry[] => {
    const tried = entryOf(round);
    if (tried?.profile === undefined) return [];
    const { agent, model } = tried.profile;
    const { outcome } = tried;
    const receipt = outcome !== undefined && 'receipt' in outcome ? outcome.receipt : undefined;
    return [
      {
        strategy: agent.strategy,
        agent: agent.agent,
        model: receipt?.model ?? model.model,
        ...(model.effort === undefined ? {} : { effort: model.effort }),
        tokens: {
          input: receipt?.usage?.inputTokens ?? 'missing',
          output: receipt?.usage?.outputTokens ?? 'missing',
        },
      },
    ];
  });
}
