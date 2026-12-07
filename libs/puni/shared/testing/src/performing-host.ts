import type {
  PuniAmbientEnvironment,
  PuniHostConfiguration,
  PuniPerformedRoundLog,
  PuniProcessStopper,
  PuniRoundSlots,
  PuniRunSandboxes,
  PuniSecretProvider,
  PuniTraceSender,
} from '@puni-monorepo/shared-ports';

/**
 * Sandboxes that open every run in its workspace whatever kind is asked, see no remotes and no
 * pushes, and know no forge: for a test whose workspace is not a git repository.
 */
export function workspaceSandboxes(): PuniRunSandboxes {
  return {
    open: ({ root, kind }) => Promise.resolve({ kind, directory: root, environment: {} }),
    close: () => Promise.resolve(),
    headOf: () => Promise.resolve(undefined),
    remoteTips: () => Promise.resolve({}),
    pushesSince: () => Promise.resolve([]),
    pullRequestsFor: () => Promise.resolve([]),
  };
}

/** A registry that finds no repository. */
export function noCheckouts() {
  const find = (): never => {
    throw new Error('this test has no repository');
  };
  return { locate: find, resolve: find };
}

/** Slots counted in memory, as the host's would count them across its processes. */
export function memorySlots(): PuniRoundSlots {
  const held = new Map<string, Map<string, number>>();
  return {
    acquire(login, limit, holder, now, until) {
      const slots = held.get(login) ?? new Map<string, number>();
      held.set(login, slots);
      const others = [...slots].filter(([other, end]) => other !== holder && end > now).length;
      if (others >= limit) return Promise.resolve(false);
      slots.set(holder, until);
      return Promise.resolve(true);
    },
    renew(login, holder, until) {
      const slots = held.get(login);
      if (slots?.has(holder) !== true) return Promise.resolve(false);
      slots.set(holder, until);
      return Promise.resolve(true);
    },
    release(login, holder) {
      held.get(login)?.delete(holder);
      return Promise.resolve();
    },
  };
}

/** A log of rounds that keeps its lines in `lines`. */
export function memoryPerformanceLog(): PuniPerformedRoundLog & {
  readonly lines: Readonly<Record<string, unknown>>[];
} {
  const lines: Readonly<Record<string, unknown>>[] = [];
  return {
    lines,
    append(entry) {
      lines.push(entry);
      return Promise.resolve();
    },
  };
}

/**
 * A trace sender that keeps what it was given in `sent`, each body with its collector, or, when
 * given `failure`, keeps nothing and throws it, as a collector that cannot be reached would.
 */
export function recordingTraceSender(failure?: string): PuniTraceSender & {
  readonly sent: { readonly endpoint: string; readonly body: unknown }[];
} {
  const sent: { readonly endpoint: string; readonly body: unknown }[] = [];
  return {
    sent,
    send(endpoint, body) {
      if (failure !== undefined) return Promise.reject(new Error(failure));
      sent.push({ endpoint, body });
      return Promise.resolve();
    },
  };
}

/**
 * A process stopper that stops nothing, identifies process `pid` as `started <pid>`, and keeps
 * each id it was asked to stop, with the identity it was given, in `stopped`.
 */
export function recordingStopper(): PuniProcessStopper & {
  readonly stopped: (readonly [number, string])[];
} {
  const stopped: (readonly [number, string])[] = [];
  return {
    stopped,
    identify: (pid) => Promise.resolve(`started ${String(pid)}`),
    stop(pid, identity) {
      stopped.push([pid, identity]);
      return Promise.resolve();
    },
  };
}

/** What a test gives {@link performingHost} in place of its defaults, the trace sender included. */
export interface PuniPerformingHostOverrides<Adapter> {
  readonly configuration?: Readonly<Record<string, unknown>>;
  readonly ambient?: Readonly<Record<string, string>>;
  readonly secretProviders?: readonly PuniSecretProvider[];
  readonly agentAdapters?: readonly Adapter[];
  readonly runSandboxes?: PuniRunSandboxes;
  readonly roundSlots?: PuniRoundSlots;
  readonly performanceLog?: PuniPerformedRoundLog;
  readonly processStopper?: PuniProcessStopper;
  readonly traceSender?: PuniTraceSender;
}

/**
 * What the workflow engine needs of a host to perform agent tasks, for a test that builds the
 * engine itself: the host's configuration files by name, its ambient variables, its secret
 * providers, the agent adapters it installs, its sandboxes, a registry of no repository, login slots, log of rounds,
 * process stopper and trace sender; none or a memory one of each unless given, sandboxes in the workspace.
 */
export function performingHost<Adapter = never>(
  given: PuniPerformingHostOverrides<Adapter> = {},
): {
  readonly hostConfiguration: PuniHostConfiguration;
  readonly ambientEnvironment: PuniAmbientEnvironment;
  readonly secretProviders: readonly PuniSecretProvider[];
  readonly agentAdapters: readonly Adapter[];
  readonly runSandboxes: PuniRunSandboxes;
  readonly checkoutRegistry: ReturnType<typeof noCheckouts>;
  readonly roundSlots: PuniRoundSlots;
  readonly performanceLog: PuniPerformedRoundLog;
  readonly processStopper: PuniProcessStopper;
  readonly traceSender: PuniTraceSender;
} {
  return {
    hostConfiguration: { read: (name) => Promise.resolve(given.configuration?.[name]) },
    ambientEnvironment: { variables: () => given.ambient ?? {} },
    secretProviders: given.secretProviders ?? [],
    agentAdapters: given.agentAdapters ?? [],
    runSandboxes: given.runSandboxes ?? workspaceSandboxes(),
    checkoutRegistry: noCheckouts(),
    roundSlots: given.roundSlots ?? memorySlots(),
    performanceLog: given.performanceLog ?? memoryPerformanceLog(),
    processStopper: given.processStopper ?? recordingStopper(),
    traceSender: given.traceSender ?? recordingTraceSender(),
  };
}

/**
 * {@link performingHost} as the providers of a container's services, for a test that builds the
 * workflow module in a container.
 */
export function performingProviders<Adapter = never>(
  given: PuniPerformingHostOverrides<Adapter> = {},
) {
  const host = performingHost(given);
  return {
    hostConfiguration: () => host.hostConfiguration,
    ambientEnvironment: () => host.ambientEnvironment,
    secretProviders: () => host.secretProviders,
    agentAdapters: () => host.agentAdapters,
    runSandboxes: () => host.runSandboxes,
    roundSlots: () => host.roundSlots,
    performanceLog: () => host.performanceLog,
    processStopper: () => host.processStopper,
    traceSender: () => host.traceSender,
  };
}
