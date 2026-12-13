import type { PuniPrincipalKind } from './principal';

export interface PuniAgent {
  readonly id: string;
  readonly kind: Extract<PuniPrincipalKind, 'ai_agent'>;
  readonly name: string;
  readonly organization: string;
  /** Absent only for an agent that acts for no person, which nothing makes yet. */
  readonly owner?: string | undefined;
  readonly blueprint?: string | undefined;
  /** Set on the one agent that stands for this person and client when a client acts as them. */
  readonly implicitFor?: { readonly person: string; readonly client: string } | undefined;
}
