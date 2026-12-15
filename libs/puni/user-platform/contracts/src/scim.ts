import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { problemOf } from './problem-text';

/** A credential of a directory's connection, which never carries its token after it is issued. */
interface PuniScimCredentialBody {
  readonly id: string;
  readonly state: 'active' | 'expired' | 'revoked' | 'decommissioned';
  readonly expiresAt: string;
}

export interface PuniScimConnectionBody {
  readonly id: string;
  readonly state: 'active' | 'decommissioning' | 'decommissioned';
  readonly credentials: readonly PuniScimCredentialBody[];
}

/** Answered once, where a credential is issued: auth keeps only a keyed digest of `token`. */
export interface PuniScimTokenBody {
  readonly connection: string;
  readonly credential: string;
  readonly token: string;
  readonly expiresAt: string;
}

/** Has an SSO connection sign in whom the directory provisioned, by its claim of `externalId`. */
const scimPairingRequest = type({
  '+': 'delete',
  scimConnection: 'string > 0',
  externalIdClaim: 'string > 0',
});

export type PuniScimPairingRequest = typeof scimPairingRequest.infer;

export function readScimPairingRequest(
  received: unknown,
): PuniValueOrProblem<PuniScimPairingRequest> {
  const request = scimPairingRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}
