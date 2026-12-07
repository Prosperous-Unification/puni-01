import type { PuniAuthorityName, PuniCertificateUse, PuniIssuedCertificate } from './certificates';
import type { PuniServiceCallEnv, PuniServiceTable } from '@puni-monorepo/shared-service';
import type { PuniTraceSender, PuniWorkflowCatalog } from '@puni-monorepo/shared-workflow';
import type { PuniNodeType } from './nodes';
import type { PuniPlayReport } from './play-report';
import type { PuniSshTarget } from './ssh-target';
import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';
import type {
  PuniCheckoutFiles,
  PuniCheckoutFilesResource,
  PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';

/** A parsed `ops ssh` request: the node, and the command to run there, none for a shell. */
export interface PuniOpsSshRequest {
  readonly kind: 'dash ops ssh';
  readonly node: string;
  readonly command: readonly string[];
}

/** A parsed `ops k3s` request: the arguments `k3s kubectl` is given, at least one. */
export interface PuniOpsK3sRequest {
  readonly kind: 'dash ops k3s';
  readonly args: readonly string[];
}

/**
 * One node of the inventory: its name, the SSH alias that reaches it, and its roles; its type, which
 * chooses its playbook, where the inventory gives one; and `test` for a throwaway machine. Changes
 * are applied only to a test machine: a real server is only ever previewed.
 */
export interface PuniOpsNode {
  readonly name: string;
  readonly ssh: string;
  readonly roles: readonly string[];
  readonly type?: PuniNodeType | undefined;
  readonly test?: true | undefined;
}

/**
 * A parsed `ops converge` request: the node; whether the test VMs' inventory names it rather
 * than the records repository's; a file of extra Ansible variables; whether to apply rather than
 * only preview; whether to approve the preview of a test machine without asking; and where an
 * applying run keeps its state.
 */
export interface PuniOpsConvergeRequest {
  readonly kind: 'dash ops converge';
  readonly node: string;
  readonly testVms: boolean;
  readonly vars?: string | undefined;
  readonly apply: boolean;
  readonly yes: boolean;
  readonly state?: string | undefined;
}

/** A parsed `ops vm up` request: the VM's name, which is a node name, and its local SSH port. */
export interface PuniOpsVmUpRequest {
  readonly kind: 'dash ops vm up';
  readonly name: string;
  readonly port: number;
}

/** A parsed `ops certs ca` request: the certificate authority to make. */
export interface PuniOpsCertsCaRequest {
  readonly kind: 'dash ops certs ca';
  readonly authority: PuniAuthorityName;
}

/** A parsed `ops certs issue` request: the certificate to issue, who signs it and its use. */
export interface PuniOpsCertsIssueRequest {
  readonly kind: 'dash ops certs issue';
  readonly name: string;
  readonly authority: PuniAuthorityName;
  readonly use: PuniCertificateUse;
  readonly addresses: readonly string[];
}

/** A parsed `ops vm down` request: the VM to remove, or every one. */
export interface PuniOpsVmDownRequest {
  readonly kind: 'dash ops vm down';
  readonly target: { readonly name: string } | { readonly all: true };
}

/** The node inventory, `dash/ops/nodes.json` of the records repository. */
export interface PuniNodeInventoryResource {
  /**
   * The node named `name` in the inventory of the records checkout `files`.
   *
   * @throws PuniNodeInventoryMissing when the inventory file does not exist.
   * @throws PuniFileUnreadable when it exists but cannot be read.
   * @throws PuniNodeInventoryInvalid naming the problem when it is not a valid inventory.
   * @throws PuniNodeUnknown listing the known names when no node has that name.
   */
  find(files: PuniCheckoutFiles, name: string): PuniOpsNode;
  /**
   * The one node holding `role`, read as {@link PuniNodeInventoryResource.find} reads.
   *
   * @throws PuniNodeRoleNotSingle when no node or more than one holds it.
   */
  findByRole(files: PuniCheckoutFiles, role: string): PuniOpsNode;
  /**
   * The node named `name` in the test VMs' inventory, `nodes.json` in `directory`, which
   * `ops vm up` writes. Every node in it must be a test machine whose SSH alias is its name.
   *
   * @throws PuniTestInventoryMissing when no VM was ever started there.
   * @throws PuniNodeInventoryInvalid naming the problem when it is not a valid test inventory.
   * @throws PuniNodeUnknown listing the known names when no node has that name.
   */
  findTestVm(directory: string, name: string): PuniOpsNode;
}

/**
 * Throwaway Ubuntu VMs for proving playbooks. Each runs under QEMU with KVM inside a container,
 * so nothing is installed on this machine. They share one SSH key; an SSH configuration and an
 * inventory name every VM that is up. All of it lives in {@link PuniTestVmsResource.directory}.
 */
export interface PuniTestVmsResource {
  /** The directory the VMs, their key, their SSH configuration and their inventory live in. */
  directory(): string;
  /**
   * Starts the VM `name` with its SSH on `127.0.0.1:port`, and waits until it answers. The image
   * the VM runs in is built from `tests/vm` under `ansible` when it is absent. A VM with no disk
   * yet is a new machine, so SSH forgets any host key it knew for that port first.
   *
   * @throws naming what failed: the disk image's download or checksum, a build, or a VM that never answered.
   */
  up(ansible: string, name: string, port: number): void;
  /**
   * Removes the VM `name`, its disk, and the host key SSH learned for it.
   *
   * @throws PuniConvergeRefused when `name` is not the name of a VM that `up` started.
   */
  down(name: string): void;
  /**
   * Removes every VM `up` started, their SSH key and what SSH learned of them; answers their names.
   */
  downAll(): readonly string[];
}

/**
 * The node a converge run works on, as a call names it: its name; which inventory names it; the
 * file of extra Ansible variables, as an absolute path, when one is given; and the directory the
 * call works in, from which the puni repository and its records are found.
 */
export interface PuniConvergeTarget {
  readonly node: string;
  readonly inventory: 'records' | 'test-vms';
  readonly vars?: string | undefined;
  readonly cwd: string;
}

/**
 * A node as converge reads it: its name, its type, whether it is a test machine, its SSH alias,
 * the address that alias points at, and why changes may not be applied through that alias, when
 * they may not (see `readSshTarget`).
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
 * The machine an apply changed: where its SSH alias pointed when it was checked, and the SHA-256
 * of the host keys SSH knows it by. A later apply that finds anything else is refused.
 */
export interface PuniAppliedTarget extends PuniSshTarget {
  readonly hostKey: string;
}

/**
 * What one run of a node's playbook did, as {@link PuniPlayReport} says, with the private file that
 * holds Ansible's whole output, and for an apply, the machine it changed.
 */
export interface PuniControllerReport extends PuniPlayReport {
  readonly log: string;
  readonly applied?: PuniAppliedTarget | undefined;
}

/**
 * How a playbook is run: as a preview or an apply; from which commit of the puni repository;
 * where Ansible sends its spans; for an apply after another, the machine that one changed; and
 * the signal that stops it.
 */
export interface PuniControllerRun {
  readonly mode: 'preview' | 'apply';
  readonly commit: string;
  readonly telemetry: { readonly endpoint: string; readonly traceparent?: string | undefined };
  readonly expected?: PuniAppliedTarget | undefined;
  readonly signal?: AbortSignal | undefined;
}

/**
 * The Ansible controller. Every run uses the playbooks of one commit of the puni repository,
 * taken with `git archive` into a private directory, never the working tree. It runs in an image
 * built from that commit's `infra/ansible/controller` and tagged by a hash of it, in a container
 * named `puni-converge-<node>`, so a node has one run at a time.
 */
export interface PuniConvergeControllerResource {
  /**
   * The collector's OTLP/HTTP base address from the host's `telemetry.json`.
   *
   * @throws PuniTelemetryCollectorMissing naming `telemetry.json` when the host has none, or it cannot be used.
   */
  collector(): Promise<string>;
  /**
   * The commit of the puni repository found from `cwd`, which every later run uses.
   *
   * @throws PuniConvergeRefused naming `infra/ansible` when it has changes not committed.
   */
  pin(cwd: string): string;
  /**
   * The node `target` names, read from its inventory again.
   *
   * @throws PuniNodeUnknown when its inventory does not name it.
   * @throws PuniNodeTypeMissing when it has no `type`.
   */
  node(target: PuniConvergeTarget): PuniConvergeNode;
  /**
   * Checks the playbook of `commit`: its syntax, then `ansible-lint --offline`.
   *
   * @throws PuniConvergeRefused naming the check that failed and the file holding its output.
   */
  check(target: PuniConvergeTarget, commit: string, signal?: AbortSignal): Promise<void>;
  /**
   * Runs the node's playbook as `run` says, after refusing a playbook or vars file that could run
   * anything outside the node (see `scanPlaybooks` and `readVars`). An apply reads
   * the node again just before it starts, and refuses one that is not a test machine, or whose
   * alias does not point at a loopback address directly; it then connects to exactly the address,
   * port and user it checked, with the test VMs' own key and known hosts, and nothing of the
   * operator's SSH configuration. When `run.expected` is given, a different machine is refused.
   *
   * @throws PuniConvergeRefused naming why, before anything runs.
   */
  play(target: PuniConvergeTarget, run: PuniControllerRun): Promise<PuniControllerReport>;
  /** A path for a new run's state, in puni's cache directory, named for `node` and the time. */
  newRunState(node: string): string;
}

/**
 * The host the `converge` workflow runs over, which `ops converge` previews with too. Each call
 * goes to the {@link PuniConvergeControllerResource}, which reads the node again every time.
 */
export interface PuniConvergeHost {
  /** As {@link PuniConvergeControllerResource.collector}. */
  collector(env: PuniServiceCallEnv): Promise<string>;
  /** As {@link PuniConvergeControllerResource.node}. */
  node(target: PuniConvergeTarget, env: PuniServiceCallEnv): Promise<PuniConvergeNode>;
  /** As {@link PuniConvergeControllerResource.pin}. */
  pin(target: PuniConvergeTarget, env: PuniServiceCallEnv): Promise<string>;
  /** As {@link PuniConvergeControllerResource.check}. */
  prepare(
    target: PuniConvergeTarget,
    commit: string,
    env: PuniServiceCallEnv,
    signal?: AbortSignal,
  ): Promise<void>;
  /** As {@link PuniConvergeControllerResource.play}. */
  play(
    target: PuniConvergeTarget,
    run: PuniControllerRun,
    env: PuniServiceCallEnv,
  ): Promise<PuniControllerReport>;
  /** As {@link PuniTraceSender.send}. */
  send(endpoint: string, body: unknown): Promise<void>;
  /** The time now. */
  now(): Date;
}

/** How a remote command ended: the exit code `ssh` returned, or why `ssh` never started. */
export type PuniRemoteShellOutcome =
  | { readonly kind: 'exited'; readonly exitCode: number }
  | { readonly kind: 'unstarted'; readonly reason: string };

/** A shell on a node, reached through `ssh` attached to this terminal. */
export interface PuniRemoteShellResource {
  /**
   * Runs `ssh <destination>` from `cwd`, an interactive shell, when `command` is empty; else
   * `ssh <destination> -- <command>`, each argument quoted for the remote POSIX shell.
   */
  run(destination: string, command: readonly string[], cwd: string): PuniRemoteShellOutcome;
}

/**
 * What asking a node for a shell did: the remote outcome once `ssh` was asked to start, a
 * `refused` command line, or a `defective` records repository, each with its one-line reason.
 */
export type PuniNodeShellOutcome =
  | PuniRemoteShellOutcome
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'defective'; readonly reason: string };

/** The capability "open a shell on a node". */
export interface PuniNodeShell {
  /** Runs `command` on the node named `node`, or opens a shell there; `cwd` finds the records. */
  open(cwd: string, node: string, command: readonly string[]): PuniNodeShellOutcome;
  /** Runs `k3s kubectl <args>` on the node holding the role `k3s-server`. */
  runKubectl(cwd: string, args: readonly string[]): PuniNodeShellOutcome;
}

/**
 * What the ops module needs from its host: these checkout resources; the call's workflows, from
 * which `ops converge --apply` starts `converge`; the trace sender converge's spans go out
 * through; and the ports its resources name in their own requirements, because only a resource
 * sees the ports.
 */
export interface PuniOpsRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly workflowCatalog: PuniWorkflowCatalog;
  readonly traceSender: PuniTraceSender;
}

/** An `ops ssh` call's input: the node, and the command to run there or none for a shell. */
export type PuniOpsSshInput = Omit<PuniOpsSshRequest, 'kind'>;

/** An `ops k3s` call's input: the `kubectl` arguments. */
export type PuniOpsK3sInput = Omit<PuniOpsK3sRequest, 'kind'>;

/** An `ops converge` call's input: the request, with its files as absolute paths. */
export type PuniOpsConvergeInput = Omit<PuniOpsConvergeRequest, 'kind'>;

/**
 * Where an applying converge run stands: `done`, applied and then applied again with no change;
 * `waiting` for a person to approve the preview's digest, with the pause their reply names and
 * why `--yes` did not approve it; or `failed` or `blocked` at a task, and why.
 */
export type PuniConvergeRunStatus =
  | { readonly status: 'done' }
  | {
      readonly status: 'waiting';
      readonly digest: string;
      readonly pause: string;
      readonly yesIgnored?: string | undefined;
    }
  | { readonly status: 'failed' | 'blocked'; readonly task: string; readonly reason: string };

/**
 * What `ops converge` did: `previewed`, the tasks that would change, their digest, and the file
 * holding Ansible's whole output; or `ran`, an applying run, with its state file and where it
 * stands.
 */
export type PuniOpsConvergeOutcome =
  | {
      readonly kind: 'previewed';
      readonly node: string;
      readonly changed: readonly string[];
      readonly digest: string;
      readonly log: string;
    }
  | {
      readonly kind: 'ran';
      readonly node: string;
      readonly state: string;
      readonly run: PuniConvergeRunStatus;
    };

/** An `ops vm up` call's input. */
export type PuniOpsVmUpInput = Omit<PuniOpsVmUpRequest, 'kind'>;

/** An `ops vm down` call's input. */
export type PuniOpsVmDownInput = Omit<PuniOpsVmDownRequest, 'kind'>;

/** An `ops certs ca` call's input. */
export type PuniOpsCertsCaInput = Omit<PuniOpsCertsCaRequest, 'kind'>;

/** An `ops certs issue` call's input. */
export type PuniOpsCertsIssueInput = Omit<PuniOpsCertsIssueRequest, 'kind'>;

/** How a remote command ended once `ssh` started: the exit code it returned. */
export type PuniRemoteShellExited = Extract<PuniRemoteShellOutcome, { readonly kind: 'exited' }>;

/**
 * The command signatures of the ops group, by command path: a shell or `kubectl` on a node, `converge`,
 * starting and removing test VMs, and making certificate authorities and the certificates they
 * issue.
 */
export interface PuniOpsCommandSignatures {
  readonly 'dash ops ssh': {
    readonly request: PuniOpsSshRequest;
    readonly input: PuniOpsSshInput;
    readonly output: PuniRemoteShellExited;
  };
  readonly 'dash ops k3s': {
    readonly request: PuniOpsK3sRequest;
    readonly input: PuniOpsK3sInput;
    readonly output: PuniRemoteShellExited;
  };
  readonly 'dash ops converge': {
    readonly request: PuniOpsConvergeRequest;
    readonly input: PuniOpsConvergeInput;
    readonly output: PuniOpsConvergeOutcome;
  };
  readonly 'dash ops vm up': {
    readonly request: PuniOpsVmUpRequest;
    readonly input: PuniOpsVmUpInput;
    readonly output: { readonly directory: string };
  };
  readonly 'dash ops vm down': {
    readonly request: PuniOpsVmDownRequest;
    readonly input: PuniOpsVmDownInput;
    readonly output: { readonly removed: readonly string[] };
  };
  readonly 'dash ops certs ca': {
    readonly request: PuniOpsCertsCaRequest;
    readonly input: PuniOpsCertsCaInput;
    readonly output: PuniIssuedCertificate;
  };
  readonly 'dash ops certs issue': {
    readonly request: PuniOpsCertsIssueRequest;
    readonly input: PuniOpsCertsIssueInput;
    readonly output: PuniIssuedCertificate;
  };
}

/** The commands of the ops group, as the command line runs them. */
export type PuniOpsCommandBindings = PuniCommandBindingTable<PuniOpsCommandSignatures>;

/**
 * What the ops module exports: the services of its commands, by command path, and the host the
 * `converge` workflow runs over.
 */
export interface PuniOpsExports {
  readonly dashOpsServices: PuniServiceTable<PuniOpsCommandSignatures>;
  readonly dashOpsConvergeHost: PuniConvergeHost;
}
