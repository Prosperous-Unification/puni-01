import type { PuniRolloutState } from '@puni-monorepo/user-platform-domain';

export type { PuniRolloutState } from '@puni-monorepo/user-platform-domain';

export interface PuniLinkedMethod {
  readonly id: string;
  readonly provider: string;
  /** Whom the provider knows the person as; of a password, the person's id. */
  readonly subject: string;
}

export interface PuniLinkedMethodRepository {
  ofPerson(person: string): Promise<readonly PuniLinkedMethod[]>;
  /** The person's sessions that `method` made, by the provider and subject each session names. */
  sessionsMadeBy(
    person: string,
    method: Pick<PuniLinkedMethod, 'provider' | 'subject'>,
  ): Promise<readonly string[]>;
}

export interface PuniRolloutRepository {
  /** `off` where the organization has no row. */
  stateOf(organization: string): Promise<PuniRolloutState>;
}
