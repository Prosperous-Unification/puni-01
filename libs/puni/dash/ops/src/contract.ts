import type { Env, Services } from '@puni-monorepo/shared-service';
import type { WorkflowCatalog } from '@puni-monorepo/shared-workflow';
import type { NodeType } from './nodes';
import type { PlayReport } from './play-report';
import type { Commands } from '@puni-monorepo/shared-command';
import type {
  CheckoutFiles,
  CheckoutFilesResource,
  RepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';

/** A parsed `ops ssh` request: the node, and the command to run there, none for a shell. */
export interface SshRequest {
  readonly kind: 'dash ops ssh';
  readonly node: string;
  readonly command: readonly string[];
}

/** A parsed `ops k3s` request: the arguments `k3s kubectl` is given, at least one. */
export interface K3sRequest {
  readonly kind: 'dash ops k3s';
  readonly args: readonly string[];
}

/**
 * One node of the inventory: its name, the SSH alias that reaches it, and its roles; its type, which
 * chooses its playbook, where the inventory gives one; and `test` for a throwaway machine. Changes
 * are applied only to a test machine: a real server is only ever previewed.
 */
export interface OpsNode {
  readonly name: string;
  readonly ssh: string;
  readonly roles: readonly string[];
  readonly type?: NodeType | undefined;
  readonly test?: true | undefined;
}

/**
 * A parsed `ops converge` request: the node; whether the test VMs' inventory names it rather
 * than the records repository's; a file of extra Ansible variables; whether to apply rather than
 * only preview; whether to approve the preview of a test machine without asking; and where an
 * applying run keeps its state.
 */
export interface ConvergeRequest {
  readonly kind: 'dash ops converge';
  readonly node: string;
  readonly testVms: boolean;
  readonly vars?: string | undefined;
  readonly apply: boolean;
  readonly yes: boolean;
  readonly state?: string | undefined;
}

/** A parsed `ops vm up` request: the VM's name, which is a node name, and its local SSH port. */
export interface VmUpRequest {
  readonly kind: 'dash ops vm up';
  readonly name: string;
  readonly port: number;
}

/** A parsed `ops vm down` request: the VM to remove, or every one. */
export interface VmDownRequest {
  readonly kind: 'dash ops vm down';
  readonly target: { readonly name: string } | { readonly all: true };
}

/** The node inventory, `dash/ops/nodes.json` of the records repository. */
export interface NodeInventoryResource {
  /**
   * The node named `name` in the inventory of the records checkout `files`.
   *
   * @throws NodeInventoryMissing when the inventory file does not exist.
   * @throws FileUnreadable when it exists but cannot be read.
   * @throws NodeInventoryInvalid naming the problem when it is not a valid inventory.
   * @throws NodeUnknown listing the known names when no node has that name.
   */
  find(files: CheckoutFiles, name: string): OpsNode;
  /**
   * The one node holding `role`, read as {@link NodeInventoryResource.find} reads.
   *
   * @throws NodeRoleNotSingle when no node or more than one holds it.
   */
  findByRole(files: CheckoutFiles, role: string): OpsNode;
  /**
   * The node named `name` in the test VMs' inventory, `nodes.json` in `directory`, which
   * `ops vm up` writes. Every node in it must be a test machine whose SSH alias is its name.
   *
   * @throws TestInventoryMissing when no VM was ever started there.
   * @throws NodeInventoryInvalid naming the problem when it is not a valid test inventory.
   * @throws NodeUnknown listing the known names when no node has that name.
   */
  findTestVm(directory: string, name: string): OpsNode;
}

/**
 * Throwaway Ubuntu VMs for proving playbooks. Each runs under QEMU with KVM inside a container,
 * so nothing is installed on this machine. They share one SSH key; an SSH configuration and an
 * inventory name every VM that is up. All of it lives in {@link TestVmsResource.directory}.
 */
export interface TestVmsResource {
  /** The directory the VMs, their key, their SSH configuration and their inventory live in. */
  directory(): string;
  /**
   * Starts the VM `name` with its SSH on `127.0.0.1:port`, and waits until it answers. The image
   * the VM runs in is built from `tests/vm` under `ansible` when it is absent.
   *
   * @throws naming what failed: the disk image's download or checksum, a build, or a VM that never answered.
   */
  up(ansible: string, name: string, port: number): void;
  /** Removes the VM `name` and its disk; answers whether it was there. */
  down(name: string): boolean;
  /** Removes every VM, their SSH key and what SSH learned of them; answers their names. */
  downAll(): readonly string[];
}

/**
 * How the controller reaches a node: through the SSH configuration file `config` (the test VMs'
 * own), or through the operator's `~/.ssh` when there is none.
 */
export interface SshAccess {
  readonly config?: string | undefined;
}

/**
 * One run of a node's playbook: the `infra/ansible` directory, the node, how SSH reaches it, and
 * a file of extra Ansible variables, when one is given.
 */
export interface ControllerPlay {
  readonly ansible: string;
  readonly node: { readonly name: string; readonly type: string; readonly ssh: string };
  readonly access: SshAccess;
  readonly vars?: string | undefined;
}

/**
 * The Ansible controller: an image built from `infra/ansible/controller` and tagged by a hash of
 * that directory, run in a container named `puni-converge-<node>`, so one node has one run at a
 * time.
 */
export interface ConvergeControllerResource {
  /**
   * The collector's OTLP/HTTP base address from the host's `telemetry.json`.
   *
   * @throws naming `telemetry.json` when the host has none, or it cannot be used.
   */
  collector(): Promise<string>;
  /**
   * The address the SSH alias `alias` points at, as `ssh -G` reads it through `access`.
   *
   * @throws naming the alias when `ssh -G` fails.
   */
  address(alias: string, access: SshAccess): string;
  /**
   * Checks the playbook's syntax, then lints it with `ansible-lint --offline`.
   *
   * @throws with what failed.
   */
  check(play: ControllerPlay): void;
  /**
   * Runs the playbook in check mode with a diff (`preview`), or applies it. Ansible sends a span
   * for each task to `telemetry.endpoint`, each a child of `telemetry.traceparent` when given.
   *
   * @throws when a container for the node is already running.
   */
  play(
    play: ControllerPlay,
    mode: 'preview' | 'apply',
    telemetry: { readonly endpoint: string; readonly traceparent?: string | undefined },
  ): PlayReport;
  /**
   * Sends an OTLP/HTTP JSON body to the collector at `endpoint`.
   *
   * @throws when the collector cannot be reached or refuses it.
   */
  send(endpoint: string, body: unknown): void;
  /** A path for a new run's state, in puni's cache directory, named for `node` and the time. */
  newRunState(node: string): string;
}

/**
 * The node a converge run works on: its name, which inventory names it, and a file of extra
 * Ansible variables, when one is given.
 */
export interface ConvergeTarget {
  readonly node: string;
  readonly inventory: 'records' | 'test-vms';
  readonly vars?: string | undefined;
}

/**
 * A node as converge reads it: its name, its type, whether it is a test machine, its SSH alias,
 * and the address that alias points at.
 */
export interface ConvergeNode {
  readonly name: string;
  readonly type: string;
  readonly test: boolean;
  readonly ssh: string;
  readonly address: string;
}

/**
 * The host the `converge` workflow runs over, which `ops converge` previews with too. Each call
 * that reads the node reads its inventory again.
 */
export interface ConvergeHost {
  /**
   * The collector's OTLP/HTTP base address from the host's `telemetry.json`.
   *
   * @throws naming `telemetry.json` when the host has none.
   */
  collector(env: Env): Promise<string>;
  /**
   * The node `target` names.
   *
   * @throws NodeUnknown when its inventory does not name it.
   * @throws NodeTypeMissing when it has no `type`.
   */
  node(target: ConvergeTarget, env: Env): Promise<ConvergeNode>;
  /** Checks the node's playbook: its syntax, then `ansible-lint`. */
  prepare(target: ConvergeTarget, node: ConvergeNode, env: Env): Promise<void>;
  /** Previews or applies the node's playbook; Ansible's spans are children of `telemetry.traceparent`. */
  play(
    target: ConvergeTarget,
    node: ConvergeNode,
    mode: 'preview' | 'apply',
    telemetry: { readonly endpoint: string; readonly traceparent?: string | undefined },
    env: Env,
  ): Promise<PlayReport>;
  /** Sends an OTLP/HTTP JSON body of spans to the collector at `endpoint`. */
  send(endpoint: string, body: unknown): Promise<void>;
  /** The time now. */
  now(): Date;
}

/** How a remote command ended: the exit code `ssh` returned, or why `ssh` never started. */
export type RemoteShellOutcome =
  | { readonly kind: 'exited'; readonly exitCode: number }
  | { readonly kind: 'unstarted'; readonly reason: string };

/** A shell on a node, reached through `ssh` attached to this terminal. */
export interface RemoteShellResource {
  /**
   * Runs `ssh <destination>` from `cwd`, an interactive shell, when `command` is empty; else
   * `ssh <destination> -- <command>`, each argument quoted for the remote POSIX shell.
   */
  run(destination: string, command: readonly string[], cwd: string): RemoteShellOutcome;
}

/**
 * What asking a node for a shell did: the remote outcome once `ssh` was asked to start, a
 * `refused` command line, or a `defective` records repository, each with its one-line reason.
 */
export type NodeShellOutcome =
  | RemoteShellOutcome
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'defective'; readonly reason: string };

/** The capability "open a shell on a node". */
export interface NodeShell {
  /** Runs `command` on the node named `node`, or opens a shell there; `cwd` finds the records. */
  open(cwd: string, node: string, command: readonly string[]): NodeShellOutcome;
  /** Runs `k3s kubectl <args>` on the node holding the role `k3s-server`. */
  runKubectl(cwd: string, args: readonly string[]): NodeShellOutcome;
}

/**
 * What the ops module needs from its host: these checkout resources; the call's workflows, from
 * which `ops converge --apply` starts `converge`; and the ports its resources name in their own
 * requirements, because only a resource sees the ports.
 */
export interface OpsRequirements {
  readonly checkoutRegistry: RepositoryRegistryResource;
  readonly checkoutFiles: CheckoutFilesResource;
  readonly workflowCatalog: WorkflowCatalog;
}

/** An `ops ssh` call's input: the node, and the command to run there or none for a shell. */
export type SshInput = Omit<SshRequest, 'kind'>;

/** An `ops k3s` call's input: the `kubectl` arguments. */
export type K3sInput = Omit<K3sRequest, 'kind'>;

/** An `ops converge` call's input: the request, with its files as absolute paths. */
export type ConvergeInput = Omit<ConvergeRequest, 'kind'>;

/**
 * Where an applying converge run stands: `done`, applied and then applied again with no change;
 * `waiting` for a person to approve the preview's digest, with the pause their reply names and
 * why `--yes` did not approve it; or `failed` or `blocked` at a task, and why.
 */
export type ConvergeRunStatus =
  | { readonly status: 'done' }
  | {
      readonly status: 'waiting';
      readonly digest: string;
      readonly pause: string;
      readonly yesIgnored?: string | undefined;
    }
  | { readonly status: 'failed' | 'blocked'; readonly task: string; readonly reason: string };

/**
 * What `ops converge` did: `previewed`, the tasks that would change and their digest; or `ran`,
 * an applying run, with its state file and where it stands.
 */
export type ConvergeOutcome =
  | {
      readonly kind: 'previewed';
      readonly node: string;
      readonly changed: readonly string[];
      readonly digest: string;
    }
  | {
      readonly kind: 'ran';
      readonly node: string;
      readonly state: string;
      readonly run: ConvergeRunStatus;
    };

/** An `ops vm up` call's input. */
export type VmUpInput = Omit<VmUpRequest, 'kind'>;

/** An `ops vm down` call's input. */
export type VmDownInput = Omit<VmDownRequest, 'kind'>;

/** How a remote command ended once `ssh` started: the exit code it returned. */
export type RemoteShellExited = Extract<RemoteShellOutcome, { readonly kind: 'exited' }>;

/**
 * The leaves of the ops group, by command path: a shell or `kubectl` on a node, `converge`, and
 * starting and removing test VMs.
 */
export interface OpsLeaves {
  readonly 'dash ops ssh': {
    readonly request: SshRequest;
    readonly input: SshInput;
    readonly output: RemoteShellExited;
  };
  readonly 'dash ops k3s': {
    readonly request: K3sRequest;
    readonly input: K3sInput;
    readonly output: RemoteShellExited;
  };
  readonly 'dash ops converge': {
    readonly request: ConvergeRequest;
    readonly input: ConvergeInput;
    readonly output: ConvergeOutcome;
  };
  readonly 'dash ops vm up': {
    readonly request: VmUpRequest;
    readonly input: VmUpInput;
    readonly output: { readonly directory: string };
  };
  readonly 'dash ops vm down': {
    readonly request: VmDownRequest;
    readonly input: VmDownInput;
    readonly output: { readonly removed: readonly string[] };
  };
}

/** The commands of the ops group, as the command line runs them. */
export type OpsCommands = Commands<OpsLeaves>;

/**
 * What the ops module exports: the services of its leaves, by command path, and the host the
 * `converge` workflow runs over.
 */
export interface OpsExports {
  readonly dashOpsServices: Services<OpsLeaves>;
  readonly dashOpsConvergeHost: ConvergeHost;
}
