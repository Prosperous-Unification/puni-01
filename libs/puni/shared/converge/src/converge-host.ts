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
  // Whether the inventory's puniManagedFrom has come: only then may a live apply change it.
  readonly puniManaged: boolean;
  readonly ssh: string;
  readonly address: string;
  readonly addressRefusal?: string | undefined;
}

/** Where `ssh -G` resolved an alias when a run pinned it; later plays connect here, not anew. */
export interface PuniSshTarget {
  readonly address: string;
  readonly port: number;
  readonly user: string;
}

export interface PuniAppliedMachine extends PuniSshTarget {
  // The jump host ssh -G named, if any: SSH still checks the node's own key, pinned below.
  readonly jump?: string | undefined;
  // The one "type key" pinned, then each "@revoked type key" known for the host: all a run's plays trust.
  readonly knownHosts: readonly string[];
  readonly hostKey: string;
}

/** A person's approval of one preview, which apply and verify plays require and check. */
export interface PuniConvergeApproval {
  readonly runId: string;
  readonly node: string;
  readonly digest: string;
  readonly commit: string;
  readonly varsSha256: string;
  readonly machine: PuniAppliedMachine;
  // Whether the preview reached a test machine; apply and verify refuse a node that is not so now.
  readonly isTestMachine: boolean;
  readonly given: boolean;
}

export interface PuniConvergePlayReport {
  readonly changed: readonly string[];
  readonly recapChanged: number;
  readonly digest: string;
  readonly failed?: string | undefined;
  readonly log: string;
  readonly applied?: PuniAppliedMachine | undefined;
  readonly varsSha256: string;
  readonly isTestMachine: boolean;
  readonly machine: PuniAppliedMachine;
}

export const convergePlayModes = ['preview', 'apply', 'verify'] as const;

export interface PuniConvergePlayOptions {
  // verify applies a test machine again, and previews a real node, expecting no change.
  readonly mode: (typeof convergePlayModes)[number];
  readonly commit: string;
  readonly telemetry: { readonly endpoint: string; readonly traceparent?: string | undefined };
  readonly approval?: PuniConvergeApproval | undefined;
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
