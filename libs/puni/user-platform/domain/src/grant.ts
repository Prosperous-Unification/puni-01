import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import type { PuniPrincipalKind } from './principal';
import type { PuniTarget } from './targets';

export interface PuniGrantKind {
  /** The kind of principal that acts under the grant. */
  readonly principalKind: PuniPrincipalKind;
  /** `role`: all that the person's role permits; `scopes`: that, cut to the row's scopes and targets. */
  readonly authority: 'role' | 'scopes';
}

export type PuniGrantKinds = Readonly<Record<string, PuniGrantKind>>;

/** All that tells one kind from another, so a kind is added here and by no change to a grant's row. */
export const grantKinds: PuniGrantKinds = {
  self: { principalKind: 'user', authority: 'role' },
  delegation: { principalKind: 'ai_agent', authority: 'scopes' },
};

export function grantKindOf(
  name: string,
  kinds: PuniGrantKinds = grantKinds,
): PuniValueOrProblem<PuniGrantKind> {
  const kind = Object.hasOwn(kinds, name) ? kinds[name] : undefined;
  if (kind !== undefined) return { value: kind };
  const known = Object.keys(kinds).join(', ');
  return { problem: `unknown grant kind ${JSON.stringify(name)}; known: ${known}` };
}

export type PuniGrantId = `grant_${string}`;

/** A grant's row. `kind` is a plain string, because a stored row may name a kind no one knows. */
export interface PuniGrant {
  readonly id: PuniGrantId;
  readonly kind: string;
  readonly organization: string;
  readonly person: string;
  /** The session a self grant was made from and ends with. */
  readonly session?: string | undefined;
  readonly agent?: string | undefined;
  readonly client?: string | undefined;
  readonly ssoConnection?: string | undefined;
  readonly scopes: readonly string[];
  readonly targets: readonly PuniTarget[];
  readonly audience: string;
  readonly parent?: PuniGrantId | undefined;
  /** 0 for a grant without a parent. */
  readonly depth: number;
  /** Absent on a self grant, which organization selection makes. */
  readonly authorizedBy?: 'consent' | 'device' | 'exchange' | undefined;
  /** The agent is the person's implicit one, whose grant has no children. */
  readonly asThemself: boolean;
  readonly consentReference?: string | undefined;
  /** Raised by each change of the row; tokens carry it as `puni_fence`. */
  readonly version: number;
  readonly expiresAt: Date;
  readonly idleUntil: Date;
  readonly state: 'active' | 'revoked';
}
