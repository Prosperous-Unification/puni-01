import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import {
  accessCatalogue,
  type PuniGrantId,
  type PuniTarget,
  targetOf,
} from '@puni-monorepo/user-platform-domain';
import { problemOf } from './problem-text';

const grantId = type('string').narrow(
  (id, context): id is PuniGrantId => id.startsWith('grant_') || context.mustBe('a grant id'),
);
const target = type('string').narrow(
  (text, context): text is PuniTarget =>
    targetOf(text).value !== undefined || context.mustBe('a target'),
);

const permission = type.enumerated(...accessCatalogue.permissions);

/**
 * RFC 7662 2.1, and an action to decide: a permission on a target, both or neither. The client's
 * own parameters are oauth-provider's to read.
 */
const introspectionRequest = type({
  '+': 'delete',
  token: 'string > 0',
  'token_type_hint?': 'string',
  'permission?': permission,
  'target?': target,
}).narrow(
  (request, context) =>
    (request.permission === undefined) === (request.target === undefined) ||
    context.reject({ path: ['permission'], expected: 'given with target, or neither' }),
);

type PuniIntrospectionRequest = typeof introspectionRequest.infer;

const decision = type({ outcome: "'allowed'", via: grantId.array() })
  .or({ outcome: "'refused'", reason: 'string > 0' })
  .or({ outcome: "'not_found' | 'approval_required'" });

const activeBody = type({
  active: 'true',
  sub: 'string > 0',
  sub_profile: "'user' | 'ai_agent'",
  grant: {
    id: grantId,
    kind: 'string > 0',
    state: "'active' | 'revoked'",
    person: 'string > 0',
    organization: 'string > 0',
    /** From the grant's parent to the root. */
    chain: grantId.array(),
    version: 'number.integer',
    expiresAt: 'string.date.iso',
  },
  /** Absent for a token that no refresh token renews. */
  'family?': { state: "'active' | 'revoked'" },
  effective: {
    permissions: permission.array(),
    targets: target.array(),
  },
  /** Decide's answer for the action asked, where one was. */
  'decision?': decision,
});

/** Auth's introspection answer, RFC 7662's `active` with what auth computed of the token's grant. */
const introspectionBody = type({ active: 'false' }).or(activeBody);

export type PuniIntrospectionBody = typeof introspectionBody.infer;

export function readIntrospectionRequest(
  received: unknown,
): PuniValueOrProblem<PuniIntrospectionRequest> {
  const request = introspectionRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}

export function readIntrospectionBody(
  received: unknown,
): PuniValueOrProblem<PuniIntrospectionBody> {
  const body = introspectionBody(received);
  return body instanceof type.errors ? { problem: problemOf(body) } : { value: body };
}
