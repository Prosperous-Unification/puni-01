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

/** A worktree asked for is the workspace itself, so a test's rounds run where it set them up. */
export function createWorkspaceSandboxes(): PuniRunSandboxes {
  return {
    open: ({ root, kind, opened }) => {
      const directory = opened?.directory ?? root;
      const asked = directory === root ? {} : { askedFrom: root };
      return Promise.resolve({ kind, directory, ...asked, environment: {} });
    },
    close: () => Promise.resolve(),
    headOf: () => Promise.resolve(undefined),
    remoteTips: () => Promise.resolve({}),
    pushesSince: () => Promise.resolve([]),
    pullRequestsFor: () => Promise.resolve([]),
  };
}

export function createAbsentCheckouts() {
  const find = (): never => {
    throw new Error('this test has no repository');
  };
  return { locate: find, resolve: find };
}

export function createMemorySlots(): PuniRoundSlots {
  const held = new Map<string, Map<string, number>>();
  return {
    acquire(login, { limit, holder, now, until }) {
      const slots = held.get(login) ?? new Map<string, number>();
      held.set(login, slots);
      const others = [...slots].filter(([other, end]) => other !== holder && end > now).length;
      if (others >= limit) return Promise.resolve(false);
      slots.set(holder, until);
      return Promise.resolve(true);
    },
    renew(login, { holder, until }) {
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

export function createMemoryPerformanceLog(): PuniPerformedRoundLog & {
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

export function createRecordingTraceSender(failure?: string): PuniTraceSender & {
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

export function createRecordingStopper(): PuniProcessStopper & {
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

export function createPerformingHost<Adapter = never>(
  given: PuniPerformingHostOverrides<Adapter> = {},
): {
  readonly hostConfiguration: PuniHostConfiguration;
  readonly ambientEnvironment: PuniAmbientEnvironment;
  readonly secretProviders: readonly PuniSecretProvider[];
  readonly agentAdapters: readonly Adapter[];
  readonly runSandboxes: PuniRunSandboxes;
  readonly checkoutRegistry: ReturnType<typeof createAbsentCheckouts>;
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
    runSandboxes: given.runSandboxes ?? createWorkspaceSandboxes(),
    checkoutRegistry: createAbsentCheckouts(),
    roundSlots: given.roundSlots ?? createMemorySlots(),
    performanceLog: given.performanceLog ?? createMemoryPerformanceLog(),
    processStopper: given.processStopper ?? createRecordingStopper(),
    traceSender: given.traceSender ?? createRecordingTraceSender(),
  };
}

export function createPerformingProviders<Adapter = never>(
  given: PuniPerformingHostOverrides<Adapter> = {},
) {
  const host = createPerformingHost(given);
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
