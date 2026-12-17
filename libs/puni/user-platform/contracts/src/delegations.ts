import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { grantId } from './grant-id';
import { problemOf } from './problem-text';

const someone = 'string > 0';

const delegationBody = type({
  id: grantId,
  organization: someone,
  person: someone,
  agent: { id: someone, name: 'string' },
  client: someone,
  scopes: 'string[]',
  targets: 'string[]',
  createdAt: 'string.date.iso',
  expiresAt: 'string.date.iso',
  /** From the delegation's parent to the root; empty for a root. */
  chain: grantId.array(),
});

export type PuniDelegationBody = typeof delegationBody.infer;

const delegationsBody = delegationBody.array();

/** The delegation and each descendant that the revocation revoked; empty where none was active. */
export type PuniDelegationRevokedBody = { readonly revoked: readonly PuniDelegationBody['id'][] };

/** RFC 7009 2.1; the client's own parameters are oauth-provider's to read. */
const tokenRevocationRequest = type({
  '+': 'delete',
  token: 'string > 0',
  'token_type_hint?': 'string',
});

type PuniTokenRevocationRequest = typeof tokenRevocationRequest.infer;

export function readGrantId(text: string): PuniValueOrProblem<PuniDelegationBody['id']> {
  const id = grantId(text);
  return id instanceof type.errors ? { problem: problemOf(id) } : { value: id };
}

export function readDelegationsBody(
  received: unknown,
): PuniValueOrProblem<readonly PuniDelegationBody[]> {
  const body = delegationsBody(received);
  return body instanceof type.errors ? { problem: problemOf(body) } : { value: body };
}

export function readTokenRevocationRequest(
  received: unknown,
): PuniValueOrProblem<PuniTokenRevocationRequest> {
  const request = tokenRevocationRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}
