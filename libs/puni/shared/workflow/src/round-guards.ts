import { describeCause } from '@puni-monorepo/shared-failures';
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
import type { PuniOpenedPullRequest, PuniPushedRef } from './contract';

/**
 * The failure a round that pushed or opened a pull request its profile forbids ends with, naming
 * what it did, or `undefined` for one that kept to its profile. A worktree observes pushes rather
 * than preventing them, so a breach is found after the round and fails it.
 */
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

/** How often a round waiting for a slot of its login asks again. */
const slotPollMs = 2000;

/**
 * How long a slot lasts unless renewed. A round renews its slot every third of that while it
 * runs, so a round runs as long as its agent does while a process that died frees its slot soon.
 */
export const slotMs = 60 * 1000;

/**
 * Takes a slot of the host login `profile` performs on, waiting until one is free, renews it
 * while the round runs, and answers what frees it; `undefined` when the step stopped first. A
 * profile on a secret or a cloud identity is bounded by its provider, not by slots.
 */
export async function takeSlot(
  context: Pick<PuniRoundContext, 'profiles' | 'slots' | 'now'>,
  profile: PuniAgentProfile,
  signal: AbortSignal,
): Promise<(() => Promise<void>) | undefined> {
  if (profile.credential.source !== 'hostLogin') return () => Promise.resolve();
  const login = profile.credential.login ?? `${profile.agent.strategy}/${profile.agent.agent}`;
  const limit = context.profiles.logins[login]?.roundsAtOnce ?? 1;
  const holder = crypto.randomUUID();
  for (;;) {
    if (signal.aborted) return undefined;
    const now = Date.parse(context.now());
    if (await context.slots.acquire(login, limit, holder, now, now + slotMs)) {
      const heartbeat = setInterval(() => {
        // A renewal that fails or finds the slot lapsed lets one more round run at once on the
        // login; the round goes on, since stopping a working agent costs more than that.
        void context.slots
          .renew(login, holder, Date.parse(context.now()) + slotMs)
          .catch(() => undefined);
      }, slotMs / 3);
      return () => {
        clearInterval(heartbeat);
        return context.slots.release(login, holder);
      };
    }
    await new Promise((resolve) => setTimeout(resolve, slotPollMs));
  }
}

/**
 * A line of the host's log of rounds for `entry`, try `tryNumber` at `executionKey`: `began` when
 * its agent starts, `ended` when it ends however it ends. The login is the one the round's receipt
 * names, else the one puni observed before it ran, so every use of a login is logged.
 */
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

/** How long a round waits for its adapter to stop once it is cancelled or out of time. */
export const stopWaitMs = 10_000;

/**
 * The variables of `ambient` that `adapter` names for `profile` (see
 * {@link PuniAgentAdapter.ambientNames}), those set: all an adapter is given of the host's.
 */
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

/**
 * What one round's session belongs to (see `PuniSessionAttributes`): the run's attributes, then the
 * task, its execution key, and the profile, its agent, how it is run, its model and its effort.
 */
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

/**
 * Performs one round through `adapter`, under the step's `signal` and the profile's own timeout,
 * told apart, with the profile's secret resolved for the round and released after, in the run's
 * workspace with its environment and what the profile permits pushing, and with the round's own
 * telemetry setting. An adapter still running `graceMs` after either stops it is left behind, and
 * the round ends cancelled or timed out.
 */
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
  const timer = setTimeout(() => {
    timeout.abort(new Error('the round ran out of time'));
  }, profile.limits.roundTimeoutMs);
  const stopping = AbortSignal.any([signal, timeout.signal]);
  let abandon: ReturnType<typeof setTimeout> | undefined;
  const abandoned = new Promise<PuniAdapterRoundOutcome>((resolve) => {
    stopping.addEventListener(
      'abort',
      () => {
        abandon = setTimeout(() => {
          resolve({ kind: 'cancelled' });
        }, graceMs);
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
    clearTimeout(timer);
    clearTimeout(abandon);
    await secret?.release();
  }
}

/** A round's credential could not be had: what blocks it. */
class RoundBlocked extends Error {
  readonly by: PuniRoundImpediment;

  constructor(by: PuniRoundImpediment) {
    super(`the round is blocked by ${by.kind}`);
    this.by = by;
  }
}

/**
 * `outcome` with the login puni observed before the round as its receipt's login: an adapter
 * reports what it spent, and puni what it was billed to.
 */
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
