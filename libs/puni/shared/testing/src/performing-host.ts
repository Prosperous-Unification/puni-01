import type {
  AmbientEnvironment,
  HostConfiguration,
  SecretProvider,
} from '@puni-monorepo/shared-ports';

/**
 * What the workflow engine needs of a host to perform agent tasks, for a test that builds the
 * engine itself: the host's configuration files by name, its ambient variables, its secret
 * providers, and the agent adapters it installs; none of each unless given.
 */
export function performingHost<Adapter = never>(
  given: {
    readonly configuration?: Readonly<Record<string, unknown>>;
    readonly ambient?: Readonly<Record<string, string>>;
    readonly secretProviders?: readonly SecretProvider[];
    readonly agentAdapters?: readonly Adapter[];
  } = {},
): {
  readonly hostConfiguration: HostConfiguration;
  readonly ambientEnvironment: AmbientEnvironment;
  readonly secretProviders: readonly SecretProvider[];
  readonly agentAdapters: readonly Adapter[];
} {
  return {
    hostConfiguration: { read: (name) => Promise.resolve(given.configuration?.[name]) },
    ambientEnvironment: { variables: () => given.ambient ?? {} },
    secretProviders: given.secretProviders ?? [],
    agentAdapters: given.agentAdapters ?? [],
  };
}

/**
 * {@link performingHost} as the providers of a container's services, for a test that builds the
 * workflow module in a container.
 */
export function performingProviders<Adapter = never>(
  given: Parameters<typeof performingHost<Adapter>>[0] = {},
) {
  const host = performingHost(given);
  return {
    hostConfiguration: () => host.hostConfiguration,
    ambientEnvironment: () => host.ambientEnvironment,
    secretProviders: () => host.secretProviders,
    agentAdapters: () => host.agentAdapters,
  };
}
