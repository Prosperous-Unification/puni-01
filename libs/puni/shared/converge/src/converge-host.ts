import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';

/**
 * The node a converge run works on, as a call names it: its name; which inventory names it (the
 * records repository's, or the test VMs' that `puni dash ops vm up` writes); the file of extra
 * Ansible variables, as an absolute path, when one is given; and the directory the call works in,
 * from which the puni repository and its records are found.
 */
export interface PuniConvergeTarget {
  readonly node: string;
  readonly inventory: 'records' | 'test-vms';
  readonly vars?: string | undefined;
  readonly cwd: string;
}

/**
 * A node as its inventory gives it, read again each time a step asks: its name, its type (which
 * chooses the playbook), whether it is a throwaway test machine, the SSH alias that reaches it,
 * the address that alias points at, and why changes may not be applied through that alias, when
 * the host says they may not.
 */
export interface PuniConvergeNode {
  readonly name: string;
  readonly type: string;
  readonly test: boolean;
  readonly ssh: string;
  readonly address: string;
  readonly addressRefusal?: string | undefined;
}

/**
 * Where an SSH alias really connects, as `ssh -G` reads it: the address, port and user. The
 * controller connects to exactly these when it applies, never to the alias again.
 */
export interface PuniSshTarget {
  readonly address: string;
  readonly port: number;
  readonly user: string;
}

/**
 * The machine an apply changed: where its SSH alias pointed when it was checked, and the SHA-256
 * of the host keys SSH knows it by. A later apply that finds anything else is refused.
 */
export interface PuniAppliedMachine extends PuniSshTarget {
  readonly hostKey: string;
}

/**
 * What one run of the playbook did, or would do in a preview: the names of the tasks that
 * changed, how many changed tasks Ansible's recap counts, the digest of the changes, why it
 * failed when it did, the private file holding Ansible's whole output, and for an apply, the
 * machine it changed.
 */
export interface PuniConvergePlayReport {
  readonly changed: readonly string[];
  readonly recapChanged: number;
  readonly digest: string;
  readonly failed?: string | undefined;
  readonly log: string;
  readonly applied?: PuniAppliedMachine | undefined;
}

/**
 * How the host runs the playbook: as a preview or an apply, from the pinned commit of the puni
 * repository, sending Ansible's spans to `telemetry.endpoint` as children of
 * `telemetry.traceparent`; for an apply after another, the machine that one changed, which it
 * must find again; and the signal that stops it.
 */
export interface PuniConvergePlayOptions {
  readonly mode: 'preview' | 'apply';
  readonly commit: string;
  readonly telemetry: { readonly endpoint: string; readonly traceparent?: string | undefined };
  readonly expected?: PuniAppliedMachine | undefined;
  readonly signal?: AbortSignal | undefined;
}

/**
 * The host the `converge` workflow runs over, which `ops converge` previews with too. Each call
 * that reads the node reads its inventory again, so a node that stopped being a test machine is
 * seen at once; and the host's `play` guards an apply itself, so the workflow's checks are not
 * the only ones.
 */
export interface PuniConvergeHost {
  /**
   * The collector's OTLP/HTTP base address from the host's `telemetry.json`.
   *
   * @throws naming `telemetry.json` when the host has none, or it cannot be used.
   */
  collector(env: PuniServiceCallEnv): Promise<string>;
  /**
   * The node `target` names.
   *
   * @throws when the inventory does not name it, or names it with no type.
   */
  node(target: PuniConvergeTarget, env: PuniServiceCallEnv): Promise<PuniConvergeNode>;
  /**
   * The commit of the puni repository the playbooks are taken from.
   *
   * @throws when `infra/ansible` has changes not committed.
   */
  pin(target: PuniConvergeTarget, env: PuniServiceCallEnv): Promise<string>;
  /**
   * Checks the playbook of `commit`: its syntax, then `ansible-lint`.
   *
   * @throws with what failed.
   */
  prepare(
    target: PuniConvergeTarget,
    commit: string,
    env: PuniServiceCallEnv,
    signal?: AbortSignal,
  ): Promise<void>;
  /**
   * Runs the playbook as `options` says.
   *
   * @throws when the host refuses it before anything runs.
   */
  play(
    target: PuniConvergeTarget,
    options: PuniConvergePlayOptions,
    env: PuniServiceCallEnv,
  ): Promise<PuniConvergePlayReport>;
  /** Sends an OTLP/HTTP JSON body of spans to the collector at `endpoint`. */
  send(endpoint: string, body: unknown): Promise<void>;
  /** The time now, which each span's start and end are read from. */
  now(): Date;
}
