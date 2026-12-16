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

export interface PuniRollout {
  readonly organization: string;
  readonly state: PuniRolloutState;
  readonly graceDate?: Date | undefined;
  /** With the next two, the SSO sign-in by which an admin made SSO available. */
  readonly openingAdmin?: string | undefined;
  readonly openingConnection?: string | undefined;
  readonly openingSignInAt?: Date | undefined;
}

export interface PuniRolloutSettingRepository {
  byOrganization(organization: string): Promise<PuniRollout | undefined>;
  /** Writes the organization's row, making it where there is none. */
  save(rollout: PuniRollout): Promise<void>;
  /** The rows of every organization where SSO is available and a grace date is set. */
  listWithGraceDates(): Promise<readonly PuniRollout[]>;
}

/** A member's wish to be asked to link no sooner than the grace date. */
export interface PuniLinkPrompt {
  readonly organization: string;
  readonly person: string;
  readonly postponedAt: Date;
}

export interface PuniLinkPromptRepository {
  byKey(key: {
    readonly organization: string;
    readonly person: string;
  }): Promise<PuniLinkPrompt | undefined>;
  /** Makes the row, or moves its time where there is one. */
  postpone(prompt: PuniLinkPrompt): Promise<void>;
  removeOfOrganization(organization: string): Promise<void>;
}
