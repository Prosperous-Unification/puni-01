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
