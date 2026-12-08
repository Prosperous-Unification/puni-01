import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';

export interface PuniConvergeTarget {
  readonly node: string;
  readonly inventory: 'records' | 'test-vms';
  readonly vars?: string | undefined;
  readonly cwd: string;
}

export interface PuniConvergeNode {
  readonly name: string;
  readonly type: string;
  readonly isTestMachine: boolean;
  readonly released: boolean;
  readonly ssh: string;
  readonly address: string;
  readonly addressRefusal?: string | undefined;
}

/** What `ssh -G` resolves an alias to; an apply connects to exactly this, never the alias. */
export interface PuniSshTarget {
  readonly address: string;
  readonly port: number;
  readonly user: string;
}

/** A later apply that finds another address or other host keys is refused. */
export interface PuniAppliedMachine extends PuniSshTarget {
  readonly hostKey: string;
}

export interface PuniConvergePlayReport {
  readonly changed: readonly string[];
  readonly recapChanged: number;
  readonly digest: string;
  readonly failed?: string | undefined;
  readonly log: string;
  readonly applied?: PuniAppliedMachine | undefined;
  readonly machine?: PuniAppliedMachine | undefined;
  readonly unpinned?: string | undefined;
}

export interface PuniConvergePlayOptions {
  readonly mode: 'preview' | 'apply';
  readonly commit: string;
  readonly telemetry: { readonly endpoint: string; readonly traceparent?: string | undefined };
  /** The machine an apply must reach: the preview's, then the first apply's; another is refused. */
  readonly expected?: PuniAppliedMachine | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** Re-reads the inventory each call, and `play` guards an apply itself, beside the workflow's checks. */
export interface PuniConvergeHost {
  collector(env: PuniServiceCallEnv): Promise<string>;
  node(target: PuniConvergeTarget, env: PuniServiceCallEnv): Promise<PuniConvergeNode>;
  pin(target: PuniConvergeTarget, env: PuniServiceCallEnv): Promise<string>;
  prepare(
    target: PuniConvergeTarget,
    commit: string,
    env: PuniServiceCallEnv,
    signal?: AbortSignal,
  ): Promise<void>;
  play(
    target: PuniConvergeTarget,
    options: PuniConvergePlayOptions,
    env: PuniServiceCallEnv,
  ): Promise<PuniConvergePlayReport>;
  send(endpoint: string, body: unknown): Promise<void>;
  now(): Date;
}
