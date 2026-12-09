import type { LangGraphRunnableConfig } from '@langchain/langgraph';
import { isRecord } from '@puni-monorepo/shared-checkout';
import type { PuniServiceCallActor, PuniSecretRef } from '@puni-monorepo/shared-service';
import {
  conversationOpenedBy,
  isExecutionKey,
  type PuniAgentAdapter,
  type PuniAgentAdapterEntry,
  type PuniAgentProfile,
  type PuniAgentConversation,
  type PuniConversationId,
  type PuniExecutionKey,
  type PuniRoundImpediment,
  type PuniJsonSchema,
  type PuniObservedLogin,
  type PuniProfileChoice,
  type PuniProfileHint,
  type PuniRoundAsk,
  type PuniAdapterRoundOutcome,
  type PuniRoundProgress,
  type PuniSessionAttributes,
  type PuniTaskPin,
} from './agent-port';
import { type PuniProfilesFile, profileNameFor, resolveProfile } from './agent-profiles';
import type {
  PuniIds,
  PuniJournalledRoundTry,
  PuniPerformedRoundLog,
  PuniProcessStopper,
  PuniRoundJournal,
  PuniRoundSlots,
  PuniRunSandboxes,
  PuniSandboxKind,
  PuniTimers,
} from './contract';
import { roundTelemetry, type PuniTelemetrySettings } from './round-telemetry';
import { ambientFor, breachOf, logLine, runAdapter, takeSlot, withLogin } from './round-guards';
import { entryOf, type PuniRoundJournalEntry } from './round-entry';
import { stopKept } from './run-cancel';
import { refuseOutsideEngine, PuniStepLeaseLost } from './failures';
import { describeCause } from '@puni-monorepo/shared-failures';

export const roundsKey = 'puni_rounds';

export interface PuniRoundContext {
  readonly runId: string;
  readonly session: PuniSessionAttributes;
  readonly telemetry: PuniTelemetrySettings;
  readonly holder: string;
  readonly journal: PuniRoundJournal;
  readonly choice: PuniProfileChoice | undefined;
  readonly profiles: PuniProfilesFile;
  readonly adapters: readonly PuniAgentAdapterEntry[];
  readonly workspace: {
    readonly kind: PuniSandboxKind;
    readonly directory: string;
    readonly environment: Readonly<Record<string, string>>;
  };
  readonly ambient: Readonly<Record<string, string>>;
  readonly host: string;
  readonly actor: PuniServiceCallActor;
  readonly sandboxes: PuniRunSandboxes;
  readonly slots: PuniRoundSlots;
  readonly log: PuniPerformedRoundLog;
  readonly stopper: PuniProcessStopper;
  readonly timers: PuniTimers;
  readonly ids: PuniIds;
  now(): string;
  observe(event: { readonly task: string } & PuniRoundProgress): void;
  resolveSecret(ref: PuniSecretRef): Promise<{ readonly value: string; release(): Promise<void> }>;
  inSandbox<Value>(work: () => Promise<Value>): Promise<Value>;
}

export function roundContextOf(config: LangGraphRunnableConfig): PuniRoundContext | undefined {
  const context: unknown = config.configurable?.[roundsKey];
  return isRoundContext(context) ? context : undefined;
}

function isRoundContext(value: unknown): value is PuniRoundContext {
  return (
    isRecord(value) &&
    typeof value['runId'] === 'string' &&
    typeof value['holder'] === 'string' &&
    isRecord(value['journal'])
  );
}

export function executionKeyOf(config: LangGraphRunnableConfig): PuniExecutionKey {
  const info: unknown = 'executionInfo' in config ? config.executionInfo : undefined;
  const key: unknown = isRecord(info) ? info['taskId'] : undefined;
  if (!isExecutionKey(key)) {
    refuseOutsideEngine("LangGraph gave the node no execution key; run it through puni's engine");
  }
  return key;
}

/** The first part of the checkpoint namespace `<node>:<key>`: a subgraph's node belongs to the attempt of the node running the subgraph. */
export function attemptKeyOf(config: LangGraphRunnableConfig): PuniExecutionKey {
  const info: unknown = 'executionInfo' in config ? config.executionInfo : undefined;
  const namespace: unknown = isRecord(info) ? info['checkpointNs'] : undefined;
  const outer = typeof namespace === 'string' ? (namespace.split('|')[0] ?? '') : '';
  const key = outer.slice(outer.lastIndexOf(':') + 1);
  if (!outer.includes(':') || !isExecutionKey(key)) {
    refuseOutsideEngine(
      "LangGraph gave the node no checkpoint namespace naming its task; run it through puni's engine",
    );
  }
  return key;
}

export type PuniRoundDecision =
  | { readonly kind: 'handOut' }
  | {
      readonly kind: 'perform';
      readonly profile: PuniAgentProfile;
      readonly adapter: PuniAgentAdapter;
      readonly digest: string;
    }
  | { readonly kind: 'blocked'; readonly by: PuniRoundImpediment };

function leaseLost(): never {
  throw new PuniStepLeaseLost({
    details: { reason: 'the step no longer holds its run, so it stopped the round' },
  });
}

/** A handed-out round keeps that decision on every replay; a performed one keeps its profile until a try ends `blocked`, `failed` or `timedOut`. Journalled before anything is done. */
export async function decideRound(
  context: PuniRoundContext,
  round: {
    readonly task: string;
    readonly executionKey: PuniExecutionKey;
    readonly pin: PuniTaskPin | undefined;
    readonly hint: PuniProfileHint | undefined;
    readonly handOutNow: boolean;
  },
): Promise<PuniRoundDecision> {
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
  const handOut = async (): Promise<PuniRoundDecision> => {
    const began = await journal.begin(runId, {
      executionKey: round.executionKey,
      tryNumber: (last?.tryNumber ?? 0) + 1,
      entry: entry(context, round.task, 'handOut'),
      holder,
    });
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

async function adapterOf(
  context: PuniRoundContext,
  profile: PuniAgentProfile,
): Promise<{ readonly adapter: PuniAgentAdapter } | { readonly blocked: PuniRoundImpediment }> {
  const { strategy, agent } = profile.agent;
  const entry = context.adapters.find(
    (candidate) => candidate.strategy === strategy && candidate.agent === agent,
  );
  if (entry === undefined) return { blocked: { kind: 'adapter', strategy, agent } };
  try {
    return { adapter: await entry.load() };
  } catch (cause) {
    return { blocked: { kind: 'adapter', strategy, agent, problem: describeCause(cause) } };
  }
}

function entry(
  context: PuniRoundContext,
  task: string,
  decision: PuniRoundJournalEntry['decision'],
): PuniRoundJournalEntry {
  return { decision, task, host: context.host, actor: context.actor, startedAt: context.now() };
}

function outcomeOf(round: PuniJournalledRoundTry): PuniAdapterRoundOutcome | undefined {
  return round.finished ? entryOf(round)?.outcome : undefined;
}

async function conversationOf(
  context: PuniRoundContext,
  profile: PuniAgentProfile,
  id: PuniConversationId | undefined,
  executionKey: PuniExecutionKey,
): Promise<PuniAgentConversation> {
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

/** A try the journal finished is answered again without performing; an unfinished one is adopted on this host, and blocks naming its host on another. */
export async function performRound(
  context: PuniRoundContext,
  decision: Extract<PuniRoundDecision, { kind: 'perform' }>,
  round: {
    readonly task: string;
    readonly executionKey: PuniExecutionKey;
    readonly attemptKey: PuniExecutionKey;
    readonly conversation: PuniConversationId | undefined;
    readonly ask: PuniRoundAsk;
    readonly instructions: string;
    readonly input: unknown;
    readonly replySchema: PuniJsonSchema;
  },
  signal: AbortSignal,
): Promise<{
  readonly outcome: PuniAdapterRoundOutcome;
  readonly conversation: PuniConversationId;
  readonly tryNumber: number;
}> {
  const { runId, journal, holder } = context;
  const { profile, adapter, digest } = decision;
  const tries = await journal.tries(runId, round.executionKey);
  const last = tries.at(-1);
  const lastEntry = entryOf(last);
  let tryNumber = (last?.tryNumber ?? 0) + 1;
  let ask = round.ask;
  let opened: PuniRoundJournalEntry | undefined;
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
  let current: PuniRoundJournalEntry = opened ?? {
    ...entry(context, round.task, 'perform'),
    profile,
    digest,
    conversation: conversation.id,
    ...(conversation.kind === 'continuing' ? { session: conversation.session } : {}),
  };
  const tried = { executionKey: round.executionKey, tryNumber, holder };
  if (opened === undefined) {
    const began = await journal.begin(runId, { ...tried, entry: current });
    if (!began) leaseLost();
  }
  const write = async (next: PuniRoundJournalEntry, { finished = false } = {}) => {
    current = next;
    const written = await journal.write(runId, { ...tried, entry: next, finished });
    if (!written) leaseLost();
  };
  let observedLogin: PuniObservedLogin | undefined;
  const finish = async (outcome: PuniAdapterRoundOutcome) => {
    await write(
      { ...current, endedAt: context.now(), outcome },
      { finished: outcome.kind !== 'cancelled' },
    );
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

  await stopKept(context.stopper, opened);
  const slot = await takeSlot(context, profile, signal);
  if (slot === undefined) return finish({ kind: 'cancelled' });
  try {
    return await context.inSandbox(async () => {
      const { directory } = context.workspace;
      const before = current.remoteTips ?? (await context.sandboxes.remoteTips(directory));
      await write({ ...current, remoteTips: before });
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
        telemetry: roundTelemetry(context.telemetry, runId, round.attemptKey),
        rememberSession: (session) => write({ ...current, session }),
        rememberProcess: async (pid) => {
          const pidIdentity = await context.stopper.identify(pid);
          await write({ ...current, pid, pidIdentity });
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

export interface PuniRoundTrySummary {
  readonly strategy: string;
  readonly agent: string;
  readonly model: string;
  readonly effort?: string | undefined;
  readonly tokens: {
    readonly input: number | 'missing';
    readonly output: number | 'missing';
  };
}

export type PuniReplyOrigin =
  | { readonly kind: 'handedOut' }
  | { readonly kind: 'performed'; readonly tries: readonly PuniRoundTrySummary[] };

export async function triesOf(
  context: PuniRoundContext,
  executionKey: PuniExecutionKey,
): Promise<readonly PuniRoundTrySummary[]> {
  const rounds = await context.journal.tries(context.runId, executionKey);
  return rounds.flatMap((round): readonly PuniRoundTrySummary[] => {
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
