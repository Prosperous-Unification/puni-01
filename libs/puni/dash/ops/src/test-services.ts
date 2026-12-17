import type { PuniTestService } from '@puni-monorepo/shared-test-services';

/** The services named, every one when none is, on `target`, the default when absent. */
export interface PuniOpsServicesUpRequest {
  readonly kind: 'dash ops services up';
  readonly services: readonly PuniTestService[];
  readonly target?: string | undefined;
}

/** As up; `force` drops live Postgres leases instead of refusing for them. */
export interface PuniOpsServicesDownRequest {
  readonly kind: 'dash ops services down';
  readonly services: readonly PuniTestService[];
  readonly target?: string | undefined;
  readonly force: boolean;
}

export type PuniOpsServicesUpInput = Omit<PuniOpsServicesUpRequest, 'kind'>;

export type PuniOpsServicesDownInput = Omit<PuniOpsServicesDownRequest, 'kind'>;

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

/**
 * The shared test services of a target, started and removed under the target's lock, each run
 * first reconciling the target's state with its labelled containers: see createTestServices.
 */
export interface PuniTestServicesResource {
  /** Pins are read from the checkout `cwd` is in. */
  up(cwd: string, input: PuniOpsServicesUpInput): Promise<PuniOpsServicesUpOutcome>;
  down(input: PuniOpsServicesDownInput): Promise<PuniOpsServicesDownOutcome>;
}

/** The signatures of `puni dash ops services up` and `down`, part of PuniOpsCommandSignatures. */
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
}
