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
