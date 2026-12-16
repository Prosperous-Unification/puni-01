export interface PuniRoundSlots {
  acquire(
    login: string,
    slot: {
      readonly limit: number;
      readonly holder: string;
      readonly now: number;
      readonly until: number;
    },
  ): Promise<boolean>;
  renew(login: string, slot: { readonly holder: string; readonly until: number }): Promise<boolean>;
  release(login: string, holder: string): Promise<void>;
}

export interface PuniPerformedRoundLog {
  append(entry: Readonly<Record<string, unknown>>): Promise<void>;
}

/** Named by id and identity, since the system gives an ended process's id to another. */
export interface PuniProcessStopper {
  identify(pid: number): Promise<string | undefined>;
  stop(pid: number, identity: string): Promise<void>;
}

/** The execution lease supplies the holder and its increasing generation for this request. */
export interface PuniHeavyRequest {
  readonly run: string;
  readonly request: string;
  readonly holder: string;
  readonly generation: number;
}

/**
 * One host grant covers a gate or VM invocation through cleanup. The host provisions its
 * identity outside account homes. Waiting runs take turns, with requests in submission order.
 * Owners keep work in their process group or the registered child's group. A suspended group
 * still holds capacity. Use a dedicated group for prompt recovery when the launcher dies.
 */
export interface PuniHeavyAdmission {
  /** A signal cancels only this waiting generation. Pass the returned reference to a child that waits for delegation before dispatch. */
  acquire(request: PuniHeavyRequest, options: { readonly signal: AbortSignal }): Promise<string>;
  renew(request: PuniHeavyRequest): void;
  /** Bind the reference to a live direct child leading its own process group. */
  delegate(request: PuniHeavyRequest, childPid: number): void;
  /** The live request for PUNI_HEAVY_DELEGATION, verified in the bound child's group before dispatch. */
  delegatedRequest(reference: string): PuniHeavyRequest;
  release(request: PuniHeavyRequest): void;
}
