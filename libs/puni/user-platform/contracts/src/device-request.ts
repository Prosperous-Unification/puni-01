import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { type PuniTarget, targetOf } from '@puni-monorepo/user-platform-domain';
import { problemOf } from './problem-text';

const optionalText = 'string > 0 | undefined';
const defaultLifetimeSeconds = 86_400;

const lifetime = type('number.integer > 0').or(
  type('string.integer.parse').to('number.integer > 0'),
);

/** RFC 9449 10: the base64url SHA-256 thumbprint of the device's public key. */
const thumbprint = type(/^[\w-]{43}$/u).describe('a base64url SHA-256 JWK thumbprint');

const deviceRequest = type({
  '+': 'delete',
  dpop_jkt: thumbprint,
  'agent?': optionalText,
  'new_agent_name?': optionalText,
  // Space-separated, as `scope` is.
  'targets?': 'string | undefined',
  'lifetime_seconds?': lifetime.or('undefined'),
  'host_name?': optionalText,
});

interface PuniDeviceRequest {
  readonly dpopJkt: string;
  readonly agent?: string | undefined;
  readonly newAgentName?: string | undefined;
  readonly targets: readonly PuniTarget[];
  readonly lifetimeSeconds: number;
  readonly hostName?: string | undefined;
}

export function readDeviceRequest(received: unknown): PuniValueOrProblem<PuniDeviceRequest> {
  const request = deviceRequest(received);
  if (request instanceof type.errors) return { problem: problemOf(request) };
  const { agent, new_agent_name: newAgentName } = request;
  if ((agent === undefined) === (newAgentName === undefined)) {
    return { problem: 'name either an agent or a new_agent_name, not both and not neither' };
  }
  const targets: PuniTarget[] = [];
  for (const text of request.targets?.split(/\s+/u).filter((part) => part !== '') ?? []) {
    const target = targetOf(text);
    if (target.value === undefined) return { problem: `targets: ${target.problem}` };
    targets.push(target.value);
  }
  return {
    value: {
      dpopJkt: request.dpop_jkt,
      agent,
      newAgentName,
      targets,
      lifetimeSeconds: request.lifetime_seconds ?? defaultLifetimeSeconds,
      hostName: request.host_name,
    },
  };
}
