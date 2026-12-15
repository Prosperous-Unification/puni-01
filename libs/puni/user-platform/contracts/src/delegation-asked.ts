import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import {
  delegationDefaultSeconds,
  delegationMostSeconds,
  type PuniTarget,
  targetOf,
} from '@puni-monorepo/user-platform-domain';

const optionalText = 'string > 0 | undefined';

const lifetime = type('number.integer > 0').or(
  type('string.integer.parse').to('number.integer > 0'),
);

/** The fields of a request that asks for a delegation: its agent, targets and lifetime. */
export const delegationFields = {
  'agent?': optionalText,
  'new_agent_name?': optionalText,
  // Space-separated, as `scope` is.
  'targets?': 'string | undefined',
  'lifetime_seconds?': lifetime.or('undefined'),
} as const;

export interface PuniDelegationAsked {
  readonly agent?: string | undefined;
  readonly newAgentName?: string | undefined;
  readonly targets: readonly PuniTarget[];
  readonly lifetimeSeconds: number;
}

interface PuniDelegationFields {
  readonly agent?: string | undefined;
  readonly new_agent_name?: string | undefined;
  readonly targets?: string | undefined;
  readonly lifetime_seconds?: number | undefined;
}

/**
 * Either an agent or a new agent's name, the targets checked one by one, 24 hours where unnamed and
 * at most 30 days.
 */
export function delegationAskedOf(
  fields: PuniDelegationFields,
): PuniValueOrProblem<PuniDelegationAsked> {
  const { agent, new_agent_name: newAgentName } = fields;
  if ((agent === undefined) === (newAgentName === undefined)) {
    return { problem: 'name either an agent or a new_agent_name, not both and not neither' };
  }
  const targets: PuniTarget[] = [];
  for (const text of fields.targets?.split(/\s+/u).filter((part) => part !== '') ?? []) {
    const target = targetOf(text);
    if (target.value === undefined) return { problem: `targets: ${target.problem}` };
    targets.push(target.value);
  }
  const lifetimeSeconds = fields.lifetime_seconds ?? delegationDefaultSeconds;
  if (lifetimeSeconds > delegationMostSeconds) {
    return {
      problem: `lifetime_seconds: a delegation lasts at most ${String(delegationMostSeconds)} seconds, 30 days`,
    };
  }
  return { value: { agent, newAgentName, targets, lifetimeSeconds } };
}
