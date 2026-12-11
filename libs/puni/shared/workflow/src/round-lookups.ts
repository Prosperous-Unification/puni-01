import { describeCause } from '@puni-monorepo/shared-failures';
import {
  conversationOpenedBy,
  type PuniAgentAdapter,
  type PuniAgentConversation,
  type PuniAgentProfile,
  type PuniConversationId,
  type PuniExecutionKey,
  type PuniProfileHint,
  type PuniRoundImpediment,
} from './agent-port';
import { proveHint } from './agent-profiles';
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
  hint: PuniProfileHint | undefined,
): Promise<{ readonly adapter: PuniAgentAdapter } | { readonly blocked: PuniRoundImpediment }> {
  const { strategy, agent } = profile.agent;
  const entry = context.adapters.find(
    (candidate) => candidate.strategy === strategy && candidate.agent === agent,
  );
  if (entry === undefined) return { blocked: { kind: 'adapter', strategy, agent } };
  let adapter: PuniAgentAdapter;
  try {
    adapter = await entry.load();
  } catch (cause) {
    return { blocked: { kind: 'adapter', strategy, agent, problem: describeCause(cause) } };
  }
  const refused = confinementRefusal(adapter, hint);
  return refused === undefined ? { adapter } : { blocked: refused };
}

/** What blocks a round under `hint` from `adapter` before it is performed, as {@link adapterOf} checks once it loads one: under {@link proveHint}, whose round writes and runs a test, an adapter that does not declare `confines` is refused naming its strategy and agent; under any other hint, nothing. */
export function confinementRefusal(
  adapter: PuniAgentAdapter,
  hint: PuniProfileHint | undefined,
): PuniRoundImpediment | undefined {
  if (hint !== proveHint || adapter.confines === true) return undefined;
  return { kind: 'adapter', strategy: adapter.strategy, agent: adapter.agent, lacks: 'confines' };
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
