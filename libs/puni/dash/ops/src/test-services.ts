import type { PuniTestService } from '@puni-monorepo/shared-test-services';

/** The services named, every one when none is, on `target`, the default when absent. */
interface PuniOpsServicesUpRequest {
  readonly kind: 'dash ops services up';
  readonly services: readonly PuniTestService[];
  readonly target?: string | undefined;
}

/** As up; `force` drops live Postgres leases instead of refusing for them. */
interface PuniOpsServicesDownRequest {
  readonly kind: 'dash ops services down';
  readonly services: readonly PuniTestService[];
  readonly target?: string | undefined;
  readonly force: boolean;
}

/** The view of `target`, the default when absent. */
interface PuniOpsServicesStatusRequest {
  readonly kind: 'dash ops services status';
  readonly target?: string | undefined;
}

/** What a shell takes from the services of `target`, the default when absent. */
interface PuniOpsServicesEnvRequest {
  readonly kind: 'dash ops services env';
  readonly target?: string | undefined;
}

/** `command` run with the services of `target`, the default when absent, that are up. */
interface PuniOpsServicesRunRequest {
  readonly kind: 'dash ops services run';
  readonly target?: string | undefined;
  readonly command: readonly string[];
}

type PuniOpsServicesUpInput = Omit<PuniOpsServicesUpRequest, 'kind'>;

type PuniOpsServicesDownInput = Omit<PuniOpsServicesDownRequest, 'kind'>;

type PuniOpsServicesStatusInput = Omit<PuniOpsServicesStatusRequest, 'kind'>;

type PuniOpsServicesEnvInput = Omit<PuniOpsServicesEnvRequest, 'kind'>;

type PuniOpsServicesRunInput = Omit<PuniOpsServicesRunRequest, 'kind'>;

/** Each service up was asked for: started now, or found healthy on its pin and kept. */
export interface PuniOpsServicesUpOutcome {
  readonly target: string;
  readonly services: readonly {
    readonly service: PuniTestService;
    readonly container: string;
    /** Its port on 127.0.0.1, which Docker chose. */
    readonly port: number;
    readonly action: 'started' | 'reused';
  }[];
}

/** The containers down removed, the lease databases it dropped, and whether the state went too. */
export interface PuniOpsServicesDownOutcome {
  readonly target: string;
  readonly removed: readonly string[];
  readonly droppedLeases: number;
  readonly isStateRemoved: boolean;
}

/** A lease database of Postgres as status saw it, under the lease lock. */
export interface PuniOpsServiceLeaseStatus {
  readonly database: string;
  /** held, released (its owner gone or its expiry passed: sweep drops it) or interrupted. */
  readonly verdict: 'held' | 'released' | 'interrupted';
  /** The process that holds it and its expiry; none while its creation has no comment yet. */
  readonly owner?: string | undefined;
  readonly expires?: Date | undefined;
}

/** One shared service of a target as status shows it; credentials only masked. */
export type PuniOpsServiceStatus =
  | { readonly service: PuniTestService; readonly kind: 'absent' }
  | {
      readonly service: PuniTestService;
      readonly kind: 'present';
      readonly container: string;
      readonly isRunning: boolean;
      readonly health: 'starting' | 'healthy' | 'unhealthy' | 'none';
      /** Its port on 127.0.0.1; none while it is stopped. */
      readonly port?: number | undefined;
      readonly pinned: string;
      readonly image: string;
      /** The image it runs is not the pin ci.yml names now. */
      readonly isDrifted: boolean;
      /** Its memory use as docker stats prints it; none while it is stopped. */
      readonly memory?: string | undefined;
      /** Seconds since it started; none while it is stopped. */
      readonly uptimeSeconds?: number | undefined;
      /** Its generated password, masked. */
      readonly password: string;
      /** Postgres's lease databases while it runs; none for Keycloak or a stopped Postgres. */
      readonly leases?: readonly PuniOpsServiceLeaseStatus[] | undefined;
    };

/** A running container of this host that counts against its memory beside the services. */
export interface PuniOpsMemoryConsumer {
  readonly container: string;
  readonly kind: 'test container' | 'test VM' | 'converge controller';
  readonly memory: string;
}

/** The services of a target, the other test containers of this host, and its free memory. */
export interface PuniOpsServicesStatusOutcome {
  readonly target: string;
  readonly services: readonly PuniOpsServiceStatus[];
  readonly consumers: readonly PuniOpsMemoryConsumer[];
  /** /proc/meminfo's MemAvailable, in KiB. */
  readonly availableKiB: number;
}

/** The services of a target that answered: Keycloak by its URL, Postgres only by name. */
export interface PuniOpsServicesEnvOutcome {
  readonly target: string;
  /** The URL with the generated password, when Keycloak is up. */
  readonly keycloakUrl?: string | undefined;
  readonly isPostgresUp: boolean;
}

/** How a services run ended: its command's exit, and a lease cleanup that failed. */
export interface PuniOpsServicesRunOutcome {
  readonly command:
    | { readonly kind: 'exited'; readonly exitCode: number }
    | { readonly kind: 'unstarted'; readonly program: string; readonly reason: string };
  /** The lease database whose release failed, and why; sweep drops it once its expiry passes. */
  readonly releaseFailure?: { readonly database: string; readonly reason: string } | undefined;
}

/**
 * The shared test services of a target, started and removed under the target's lock, each run
 * first reconciling the target's state with its labelled containers: see createTestServices.
 */
export interface PuniTestServicesResource {
  /** Pins are read from the checkout `cwd` is in. */
  up(cwd: string, input: PuniOpsServicesUpInput): Promise<PuniOpsServicesUpOutcome>;
  down(input: PuniOpsServicesDownInput): Promise<PuniOpsServicesDownOutcome>;
  /** Pins are read from the checkout `cwd` is in; it changes nothing and takes no lock. */
  status(cwd: string, input: PuniOpsServicesStatusInput): Promise<PuniOpsServicesStatusOutcome>;
  /** Each service the state calls up, asked first; it takes no lease. */
  env(cwd: string, input: PuniOpsServicesEnvInput): Promise<PuniOpsServicesEnvOutcome>;
  /**
   * Runs the command in `cwd` with each service the state calls up, asked first, and a Postgres
   * lease of its own held while it runs.
   */
  run(cwd: string, input: PuniOpsServicesRunInput): Promise<PuniOpsServicesRunOutcome>;
}

/** The signatures of `puni dash ops services`, part of PuniOpsCommandSignatures. */
export interface PuniOpsServicesSignatures {
  readonly 'dash ops services up': {
    readonly request: PuniOpsServicesUpRequest;
    readonly input: PuniOpsServicesUpInput;
    readonly output: PuniOpsServicesUpOutcome;
  };
  readonly 'dash ops services down': {
    readonly request: PuniOpsServicesDownRequest;
    readonly input: PuniOpsServicesDownInput;
    readonly output: PuniOpsServicesDownOutcome;
  };
  readonly 'dash ops services status': {
    readonly request: PuniOpsServicesStatusRequest;
    readonly input: PuniOpsServicesStatusInput;
    readonly output: PuniOpsServicesStatusOutcome;
  };
  readonly 'dash ops services env': {
    readonly request: PuniOpsServicesEnvRequest;
    readonly input: PuniOpsServicesEnvInput;
    readonly output: PuniOpsServicesEnvOutcome;
  };
  readonly 'dash ops services run': {
    readonly request: PuniOpsServicesRunRequest;
    readonly input: PuniOpsServicesRunInput;
    readonly output: PuniOpsServicesRunOutcome;
  };
}
