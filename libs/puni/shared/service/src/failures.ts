import { defineException } from 'application-exception';

/**
 * The env was asked for outside a call. The env exists only in the child container a call opens,
 * so whatever asked was resolved from the host's own container.
 */
export const EnvOutsideCall = defineException({
  tag: 'puni/shared-service/EnvOutsideCall',
  message: () =>
    'the env exists only inside a service call; resolve the service from the call container callService opens',
});

/** A call asked for a secret by a name its env does not declare. */
export const SecretNotDeclared = defineException({
  tag: 'puni/shared-service/SecretNotDeclared',
  message: ({ name }: { name: string }) =>
    `the call asked for the secret ${name}, which its env does not declare; add ${name} to env.secrets`,
});

/** A secret reference names a provider this host does not install. */
export const SecretProviderUnknown = defineException({
  tag: 'puni/shared-service/SecretProviderUnknown',
  message: ({ name, provider, installed }: { name: string; provider: string; installed: string }) =>
    `the secret ${name} names the provider ${provider}, which this host does not install; installed: ${installed}`,
});

/**
 * A call refused for what it asked: an option, name or state the repository does not take. The
 * CLI prints its reason as one `error: ` line and exits 2. `repair` is what a caller may change for
 * the call to be taken, where one can: the values a record is filed under.
 */
export const CallRefused = defineException({
  tag: 'puni/shared-service/CallRefused',
  message: ({
    reason,
  }: {
    readonly reason: string;
    readonly repair?: 'record-values' | undefined;
  }) => reason,
});

/**
 * A call that could not do what it asked because an input is defective or unreadable: a
 * repository, a file, a tool. The CLI prints its reason as one `error: ` line and exits 1.
 */
export const CallDefective = defineException({
  tag: 'puni/shared-service/CallDefective',
  message: ({ reason }: { readonly reason: string }) => reason,
});

/** Throws {@link CallRefused} with `reason` and `repair`, keeping `cause` when there is one. */
export function refuseCall(reason: string, cause?: unknown, repair?: 'record-values'): never {
  throw new CallRefused({ details: { reason, repair }, cause });
}

/** Throws {@link CallDefective} with `reason`, keeping `cause` when there is one. */
export function defectCall(reason: string, cause?: unknown): never {
  throw new CallDefective({ details: { reason }, cause });
}
