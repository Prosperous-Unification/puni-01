import { describeCause, settled } from '@puni-monorepo/shared-failures';
import type {
  PuniAgentAdapter,
  PuniAgentProfile,
  PuniAdapterRoundRequest,
  PuniExecutionKey,
  PuniRoundImpediment,
  PuniObservedLogin,
  PuniAdapterRoundOutcome,
  PuniSessionAttributes,
} from './agent-port';
import type { PuniRoundContext } from './agent-rounds';
import type { PuniRoundJournalEntry } from './round-entry';
import type { PuniOpenedPullRequest, PuniPushedRef, PuniScheduledCall } from './contract';
import { PuniRoundTimedOut } from './failures';

/** A worktree observes pushes rather than preventing them, so a breach is found after the round and fails it. */
export function breachOf(
  profile: PuniAgentProfile,
  pushes: readonly PuniPushedRef[],
  pullRequests: readonly PuniOpenedPullRequest[] | undefined,
): PuniAdapterRoundOutcome | undefined {
  if (profile.permissions.push === 'forbidden' && pushes.length > 0) {
    return {
      kind: 'failed',
      reason: `the round pushed ${pushes.map((push) => `${push.remote} ${push.ref}`).join(', ')}, which its profile forbids`,
    };
  }
  if (
    profile.permissions.pullRequest === 'forbidden' &&
    pushes.length > 0 &&
    pullRequests === undefined
  ) {
    return {
      kind: 'failed',
      reason:
        'the round pushed, and no forge could be asked whether it opened a pull request, which its profile forbids',
    };
  }
  if (profile.permissions.pullRequest === 'forbidden' && (pullRequests?.length ?? 0) > 0) {
    return {
      kind: 'failed',
      reason: `the round opened ${(pullRequests ?? []).map((request) => request.url).join(', ')}, which its profile forbids`,
    };
  }
  return undefined;
}

const slotPollMs = 2000;

/** Renewed every third of this while a round runs, so a round lasts as long as its agent while a dead process frees its slot soon. */
export const slotMs = 60 * 1000;

/** A profile on a secret or a cloud identity is bounded by its provider, not by slots. `undefined` when the step stopped first. */
export async function takeSlot(
  context: Pick<PuniRoundContext, 'profiles' | 'slots' | 'now' | 'timers' | 'ids'>,
  profile: PuniAgentProfile,
  signal: AbortSignal,
): Promise<(() => Promise<void>) | undefined> {
  if (profile.credential.source !== 'hostLogin') return () => Promise.resolve();
  const login = profile.credential.login ?? `${profile.agent.strategy}/${profile.agent.agent}`;
  const limit = context.profiles.logins[login]?.roundsAtOnce ?? 1;
  const holder = context.ids.unique();
  for (;;) {
    if (signal.aborted) return undefined;
    const now = Date.parse(context.now());
    if (await context.slots.acquire(login, { limit, holder, now, until: now + slotMs })) {
      const heartbeat = context.timers.every(slotMs / 3, () => {
        // A renewal that fails or finds the slot lapsed lets one more round run at once on the
        // login; the round goes on, since stopping a working agent costs more than that.
        void settled(
          context.slots.renew(login, { holder, until: Date.parse(context.now()) + slotMs }),
        );
      });
      return () => {
        heartbeat.stop();
        return context.slots.release(login, holder);
      };
    }
    await new Promise<void>((resolve) => context.timers.after(slotPollMs, resolve));
  }
}

/** The login is the receipt's, else the one observed before the round, so every use of a login is logged. */
export function logLine(
  context: PuniRoundContext,
  entry: PuniRoundJournalEntry,
  executionKey: PuniExecutionKey,
  tryNumber: number,
  event: 'began' | 'ended',
  observed: PuniObservedLogin | undefined,
): Readonly<Record<string, unknown>> {
  const outcome = entry.outcome;
  const receipt = outcome !== undefined && 'receipt' in outcome ? outcome.receipt : undefined;
  return {
    at: context.now(),
    event,
    runId: context.runId,
    task: entry.task,
    executionKey,
    tryNumber,
    host: entry.host,
    actor: entry.actor,
    profile: entry.profile?.name,
    strategy: entry.profile?.agent.strategy,
    agent: entry.profile?.agent.agent,
    model: entry.profile?.model.model,
    credential: entry.profile?.credential.source,
    login: receipt?.login ?? observed,
    ...(event === 'ended' ? { outcome: outcome?.kind, usage: receipt?.usage } : {}),
    pushes: entry.pushes ?? [],
    pullRequests: entry.pullRequests ?? [],
  };
}

export const stopWaitMs = 10_000;

export function ambientFor(
  adapter: PuniAgentAdapter,
  profile: PuniAgentProfile,
  ambient: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  const named: Record<string, string> = {};
  for (const name of adapter.ambientNames(profile)) {
    const value = ambient[name];
    if (value !== undefined) named[name] = value;
  }
  return named;
}

export function sessionOf(
  context: Pick<PuniRoundContext, 'session'>,
  profile: PuniAgentProfile,
  round: Pick<PuniAdapterRoundRequest, 'task' | 'executionKey'>,
): PuniSessionAttributes {
  const { effort } = profile.model;
  return {
    ...context.session,
    'puni.task.name': round.task,
    'puni.task.execution_key': round.executionKey,
    'puni.profile.name': profile.name,
    'puni.agent.name': profile.agent.agent,
    'puni.agent.strategy': profile.agent.strategy,
    'gen_ai.request.model': profile.model.model,
    ...(effort === undefined ? {} : { 'puni.agent.effort': effort }),
  };
}

/** An adapter still running `graceMs` after the signal or the timeout is left behind. */
export async function runAdapter(
  context: PuniRoundContext,
  adapter: PuniAgentAdapter,
  profile: PuniAgentProfile,
  signal: AbortSignal,
  round: Pick<
    PuniAdapterRoundRequest,
    | 'executionKey'
    | 'conversation'
    | 'ask'
    | 'task'
    | 'instructions'
    | 'input'
    | 'replySchema'
    | 'telemetry'
    | 'rememberSession'
    | 'rememberProcess'
  >,
  graceMs: number = stopWaitMs,
): Promise<PuniAdapterRoundOutcome> {
  let secret: { readonly value: string; release(): Promise<void> } | undefined;
  const timeout = new AbortController();
  const timer = context.timers.after(profile.limits.roundTimeoutMs, () => {
    timeout.abort(new PuniRoundTimedOut({ details: { afterMs: profile.limits.roundTimeoutMs } }));
  });
  const stopping = AbortSignal.any([signal, timeout.signal]);
  let abandon: PuniScheduledCall | undefined;
  const abandoned = new Promise<PuniAdapterRoundOutcome>((resolve) => {
    stopping.addEventListener(
      'abort',
      () => {
        abandon = context.timers.after(graceMs, () => {
          resolve({ kind: 'cancelled' });
        });
      },
      { once: true },
    );
  });
  try {
    const performing = adapter.performRound(
      {
        ...round,
        profile,
        session: sessionOf(context, profile, round),
        workspace: {
          kind: context.workspace.kind,
          directory: context.workspace.directory,
          environment: { ...context.workspace.environment, PUNI_PUSH: profile.permissions.push },
        },
        credential: async () => {
          if (profile.credential.source !== 'secret') return undefined;
          try {
            secret ??= await context.resolveSecret(profile.credential.ref);
          } catch (cause) {
            throw new RoundBlocked({
              kind: 'secret',
              ref: profile.credential.ref,
              problem: describeCause(cause),
            });
          }
          return secret.value;
        },
        reportProgress: (progress) => {
          context.observe({ task: round.task, ...progress });
        },
        ambient: ambientFor(adapter, profile, context.ambient),
      },
      stopping,
    );
    const outcome = await Promise.race([performing, abandoned]);
    if (outcome.kind === 'cancelled' && timeout.signal.aborted && !signal.aborted) {
      return { kind: 'timedOut', afterMs: profile.limits.roundTimeoutMs };
    }
    return outcome;
  } catch (cause) {
    if (cause instanceof RoundBlocked) return { kind: 'blocked', by: cause.by };
    if (signal.aborted) return { kind: 'cancelled' };
    if (timeout.signal.aborted) return { kind: 'timedOut', afterMs: profile.limits.roundTimeoutMs };
    return { kind: 'failed', reason: describeCause(cause) };
  } finally {
    timer.stop();
    abandon?.stop();
    await secret?.release();
  }
}

class RoundBlocked extends Error {
  readonly by: PuniRoundImpediment;

  constructor(by: PuniRoundImpediment) {
    super(`the round is blocked by ${by.kind}`);
    this.by = by;
  }
}

/** An adapter reports what it spent; puni, what it was billed to. */
export function withLogin(
  outcome: PuniAdapterRoundOutcome,
  login: PuniObservedLogin,
): PuniAdapterRoundOutcome {
  if (outcome.kind === 'replied' || outcome.kind === 'unreadable') {
    return { ...outcome, receipt: { ...outcome.receipt, login } };
  }
  if ((outcome.kind === 'blocked' || outcome.kind === 'failed') && outcome.receipt !== undefined) {
    return { ...outcome, receipt: { ...outcome.receipt, login } };
  }
  return outcome;
}
