import { describeCause } from '@puni-monorepo/shared-failures';
import {
  conversationOpenedBy,
  type PuniAgentAdapter,
  type PuniAgentConversation,
  type PuniAgentProfile,
  type PuniConversationId,
  type PuniExecutionKey,
  type PuniRoundImpediment,
} from './agent-port';
import type { PuniRoundContext } from './agent-rounds';
import { PuniStepLeaseLost } from './failures';
import { entryOf } from './round-entry';

export function leaseLost(): never {
  throw new PuniStepLeaseLost({
    details: { reason: 'the step no longer holds its run, so it stopped the round' },
  });
}

export async function adapterOf(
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

export async function conversationOf(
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
