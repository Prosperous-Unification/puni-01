import type { PuniAuthorityName, PuniCertificateSpec, PuniIssuedCertificate } from './certificates';
import type {
  PuniCallStop,
  PuniServiceCallEnv,
  PuniServiceTable,
} from '@puni-monorepo/shared-service';
import type { PuniTraceSender, PuniWorkflowCatalog } from '@puni-monorepo/shared-workflow';
import type { PuniNodeType } from './nodes';
import type { PuniInfraTestScope, PuniInfraTestStamp } from './infra-tests';
import type { PuniTestVarsFixtures } from './test-vars';
import type { PuniDashboardName } from './dashboard/dashboards';
import type { PuniInfraTestRun, PuniScriptRun } from './infra-test-run';
import type { PuniScenario } from './verify-cases';
import type { PuniCaseVerdict, PuniInventoryVerdict, PuniVerifyReadout } from './verify-report';
import type {
  PuniAppliedMachine,
  PuniConvergeHost,
  PuniConvergeNode,
  PuniConvergePlayOptions,
  PuniConvergePlayReport,
  PuniConvergeTarget,
} from '@puni-monorepo/shared-converge';
import type {
  PuniAttachedProcessExited,
  PuniAttachedProcessOutcome,
  PuniCommandBindingTable,
} from '@puni-monorepo/shared-command';
import type {
  PuniCheckoutFiles,
  PuniCheckoutFilesResource,
  PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import type { PuniOpsServicesSignatures } from './test-services';

export interface PuniOpsSshRequest {
  readonly kind: 'dash ops node ssh';
  readonly node: string;
  readonly command: readonly string[];
}

/** `port` is the dashboard's own unless given; `testVm` names a test VM in place of the records' k3s server. */
type PuniOpsDashboardRequest = {
  readonly kind: 'dash ops dashboard';
  readonly dashboard: PuniDashboardName;
  readonly port?: number | undefined;
  readonly testVm?: string | undefined;
};

export interface PuniOpsK3sRequest {
  readonly kind: 'dash ops k3s';
  readonly args: readonly string[];
}

/** At most one of `node` and `testVm`, and of `readOnly` and `write`: see createK9sSessions. */
interface PuniOpsK9sRequest {
  readonly kind: 'dash ops k9s';
  readonly node?: string | undefined;
  readonly testVm?: string | undefined;
  readonly port?: number | undefined;
  readonly readOnly: boolean;
  readonly write: boolean;
  readonly kubeconfigOnly: boolean;
}

/** One node of an inventory. Handing a node to puni is the owner's act, committed to the records. */
export interface PuniOpsNode {
  readonly name: string;
  readonly ssh: string;
  readonly roles: readonly string[];
  readonly type?: PuniNodeType | undefined;
  readonly test?: true | undefined;
  /**
   * When puni starts managing the node, as UTC `YYYY-MM-DDTHH:MM:SSZ`: from then on a live apply
   * may change it; before then, or absent, it is only previewed.
   */
  readonly puniManagedFrom?: string | undefined;
  // No playbook reads it yet: base is to admit the proxy's root keys only where it is set.
  readonly proxyRootReleased?: true | undefined;
  /**
   * The server's memory in GiB, which the shares of its placement labels may not exceed:
   * required once it holds one (see clusterPlacementOf).
   */
  readonly memoryGiB?: number | undefined;
}

interface PuniOpsConvergeRequest {
  readonly kind: 'dash ops node converge';
  readonly node: string;
  readonly testVms: boolean;
  readonly vars?: string | undefined;
  readonly apply: boolean;
  readonly yes: boolean;
  readonly state?: string | undefined;
}

interface PuniOpsNodeListRequest {
  readonly kind: 'dash ops node list';
  readonly inventory: PuniConvergeTarget['inventory'];
  readonly json: boolean;
}

/** One node as `puni dash ops node list` shows it: never its SSH alias or an address. */
interface PuniOpsListedNode {
  readonly name: string;
  readonly type?: PuniNodeType | undefined;
  readonly puniManagedFrom?: string | undefined;
}

/**
 * The nodes of one inventory, in its order. The test VMs' inventory is absent until
 * `puni dash ops vm up` first writes it, and lists no node then.
 */
export interface PuniOpsNodeListOutcome {
  readonly inventory: PuniConvergeTarget['inventory'];
  readonly nodes: readonly PuniOpsListedNode[];
}

interface PuniOpsVerifyRequest {
  readonly kind: 'dash ops node verify';
  readonly node: string;
  readonly inventory: PuniConvergeTarget['inventory'];
  readonly vars?: string | undefined;
  readonly json: boolean;
}

interface PuniOpsTestRequest {
  readonly kind: 'dash ops vm test';
  readonly types: readonly PuniNodeType[];
  readonly keep: boolean;
  /** Break only the cases of the roles changed since the last passing full test; no scenario. */
  readonly quick: boolean;
  readonly json: boolean;
}

interface PuniOpsVmUpRequest {
  readonly kind: 'dash ops vm up';
  readonly name: string;
  readonly port: number;
}

interface PuniOpsCertsCaRequest {
  readonly kind: 'dash ops certs ca';
  readonly authority: PuniAuthorityName;
}

interface PuniOpsCertsIssueRequest extends PuniCertificateSpec {
  readonly kind: 'dash ops certs issue';
}

interface PuniOpsVmDownRequest {
  readonly kind: 'dash ops vm down';
  readonly target: { readonly name: string } | { readonly all: true };
}

export interface PuniNodeInventoryResource {
  /** Every node of the records repository's inventory, in its order. */
  list(files: PuniCheckoutFiles): readonly PuniOpsNode[];
  /** Every test VM of the test VMs' inventory in `directory`; none when it has none yet. */
  listTestVms(directory: string): readonly PuniOpsNode[];
  find(files: PuniCheckoutFiles, name: string): PuniOpsNode;
  findByRole(files: PuniCheckoutFiles, role: string): PuniOpsNode;
  /** Every node in it must be a test machine whose SSH alias is its name. */
  findTestVm(directory: string, name: string): PuniOpsNode;
}

/** Each runs under QEMU with KVM inside a container, so nothing is installed on this machine. */
/** A type's test VM size, `vm` in its own case file; a host with less free memory refuses it. */
export interface PuniTestVmSize {
  readonly memoryGiB: number;
  readonly processors: number;
  readonly diskGiB: number;
}

/**
 * This host's free memory and the one host-wide lock that serialises what starts against it, test
 * VMs and the shared services alike. A start reads the free memory and starts its process under
 * the lock, so two starts never both count the same free memory.
 */
export interface PuniHostMemoryResource {
  /** The lock file, host-memory.lock in puni's state directory. */
  lockPath(): string;
  /** The memory free for a new process now, in KiB, as /proc/meminfo's MemAvailable says. */
  availableKiB(): number;
  /**
   * Runs `work` holding the lock, and releases it after. A lock whose owner is gone, or was
   * recorded under an earlier boot, is taken over; one a live owner holds is waited for up to
   * `hostMemoryLockWait.limitMs`, then refused naming the file and that owner.
   */
  runHoldingLock<Output>(work: () => Output | Promise<Output>): Promise<Output>;
}

export interface PuniTestVmsResource {
  directory(): string;
  /**
   * A VM with no disk yet is a new machine, so SSH first forgets any host key it knew for that
   * port. It is of `size`, every type's by default, and refused by name before anything runs
   * (PuniTestVmHostShort) where this host has less memory free; under the host memory lock the
   * free memory is read again just before its container runs, and refused the same way.
   */
  up(ansible: string, name: string, port: number, size?: PuniTestVmSize): Promise<void>;
  down(name: string): void;
  downAll(): readonly string[];
  /** The VMs that are up. */
  names(): readonly string[];
  /** Runs a bash script as root on one of the VMs, refusing any other name: its exit and error. */
  runAsRoot(
    name: string,
    script: string,
  ): Promise<{ readonly exitCode: number | null; readonly lastError: string }>;
  /**
   * The values a type's test vars name as `${puni:NAME}`, made for one VM: the VMs' and the jump
   * key's public halves, the addresses of its SSH connection (`ssh_source`, `vm_address`),
   * WireGuard keys and a test authority's TLS certificates and keys.
   */
  fixtures(name: string): PuniTestVarsFixtures;
}

interface PuniNodeVerifyRun {
  readonly readout: PuniVerifyReadout;
  readonly scenarios: readonly PuniScenario[];
  /** Ansible's whole output, in a private file in puni's cache. */
  readonly log: string;
  /** The vars file and pinned machine the probes read, which the preview's must equal. */
  readonly varsSha256: string;
  readonly machine: PuniAppliedMachine;
}

export type PuniNodeVerify = (
  target: PuniConvergeTarget,
  run: {
    readonly commit: string;
    readonly telemetry: { readonly endpoint: string };
    readonly signal?: AbortSignal | undefined;
  },
  env: PuniServiceCallEnv,
) => Promise<PuniNodeVerifyRun>;

/** A test VM's apply of one commit, of `roles` alone when given (guard and base run in any). */
export type PuniTestApplyRun = Pick<PuniConvergePlayOptions, 'commit' | 'telemetry' | 'signal'> & {
  readonly roles?: readonly string[] | undefined;
};

/** Runs one commit's playbooks, never the working tree; one container per node at a time. */
export interface PuniConvergeControllerResource {
  collector(): Promise<string>;
  pin(cwd: string): string;
  node(target: PuniConvergeTarget): PuniConvergeNode;
  check(target: PuniConvergeTarget, commit: string, signal?: AbortSignal): Promise<void>;
  play(
    target: PuniConvergeTarget,
    run: PuniConvergePlayOptions,
    env: PuniServiceCallEnv,
  ): Promise<PuniConvergePlayReport>;
  /** The default is a private directory in the records workspace's ignored run area. */
  newRunState(cwd: string): string;
  /** `git rev-parse COMMIT:infra/ansible`: the tree a test stamp is written for and read at. */
  treeOf(cwd: string, commit: string): string;
  /** The files under `infra/ansible` that differ between two commits, by their path there. */
  changedSince(cwd: string, base: string, commit: string): readonly string[];
  /** Runs `work` on a removed-after tree of `commit`, `infra/cluster` beside its `infra/ansible`. */
  withTestedTree<Value>(
    cwd: string,
    commit: string,
    work: (ansible: string) => Promise<Value>,
  ): Promise<Value>;
  /**
   * Why a live apply of a real node at `commit` is refused for want of a passing
   * `puni dash ops vm test` of its type at that tree; undefined when one stands, or for a test VM.
   */
  stampGate(cwd: string, commit: string, node: PuniConvergeNode): string | undefined;
  /** Reads a node with the verify play, changing nothing, and judges it by its type's cases. */
  verify: PuniNodeVerify;
  /** A live apply of a test VM through guard: see createTestVmApply. */
  testApply(
    target: PuniConvergeTarget,
    run: PuniTestApplyRun,
    env: PuniServiceCallEnv,
  ): Promise<PuniConvergePlayReport & { readonly changeId: string; readonly image: string }>;
}

export interface PuniRemoteShellResource {
  /** Each argument is quoted for the remote POSIX shell. */
  run(destination: string, command: readonly string[], cwd: string): PuniAttachedProcessOutcome;
}

export type PuniNodeShellOutcome = PuniAttachedProcessOutcome | PuniCallStop;

export interface PuniNodeShell {
  open(cwd: string, node: string, command: readonly string[]): PuniNodeShellOutcome;
  runKubectl(cwd: string, args: readonly string[]): PuniNodeShellOutcome;
}

/** What a captured step answered once it ended, as `runAwaited` of the process runner answers it. */
export type PuniK9sStepOutcome =
  | {
      readonly kind: 'exited';
      readonly exitCode: number | null;
      readonly stdout: string;
      readonly stderr: string;
    }
  | { readonly kind: 'unstarted'; readonly reason: string };

/** A child sharing this terminal, as the attached sessions start it. */
export type PuniK9sChild =
  | {
      readonly kind: 'started';
      /** SIGTERM, then SIGKILL once `graceMs` passes; resolves to what `exited` resolves to. */
      stop(graceMs: number): Promise<number>;
      /** The exit code, or 128 plus the number of the signal that ended the child. */
      readonly exited: Promise<number>;
    }
  | { readonly kind: 'unstarted'; readonly reason: string };

/** While held, SIGINT, SIGTERM and SIGHUP are only noted, the first of them, until it is released. */
export interface PuniK9sSignalGuard {
  noted(): string | undefined;
  readonly whenNoted: Promise<string>;
  release(): void;
}

/** A signal aborted once a time passes; stopped when the call it bounds ends first. */
interface PuniK9sDeadline {
  readonly signal: AbortSignal;
  stop(): void;
}

/**
 * Everything of this host a k9s session touches: its signals, tools, local ports, private files,
 * captured steps, attached child, terminal output and waits. Every path is absolute.
 */
export interface PuniK9sSessionResource {
  guardSignals(): PuniK9sSignalGuard;
  /** The tool's path on `PATH`, or `undefined` when it is not there. */
  which(tool: string): string | undefined;
  /** `unknown` where this host has no socket tables to read. */
  portUse(port: number): 'in use' | 'free' | 'unknown';
  freePort(): { readonly port: number } | { readonly problem: string };
  /** A new directory of mode 0700 in the person's runtime directory, else the system's temporary one. */
  makePrivateDirectory(): string;
  writePrivateFile(path: string, text: string): void;
  /** No error when the file is already absent. */
  removePrivateFile(path: string): void;
  /** With everything below it; no error when already absent. */
  removeDirectory(path: string): void;
  /** Runs `argv` to its end with its output captured; `signal` stops it. */
  runCaptured(
    argv: readonly string[],
    options: { readonly cwd: string; readonly signal: AbortSignal },
  ): Promise<PuniK9sStepOutcome>;
  startAttached(argv: readonly string[], options: { readonly cwd: string }): PuniK9sChild;
  writeStdout(text: string): void;
  writeStderr(text: string): void;
  sleep(ms: number): Promise<void>;
  deadlineAfter(ms: number): PuniK9sDeadline;
}

/** `puni dash ops services up` and `down`: see createTestServicesCommands. */
export type PuniTestServicesCommands = PuniServiceTable<PuniOpsServicesSignatures>;

/** `puni dash ops k9s`: see createK9sSessions. */
export type PuniK9sSessions = PuniServiceTable<PuniOpsCommandSignatures>['dash ops k9s'];

/** How `puni dash ops dashboard` reaches the k3s server, and what it asks of this machine. */
export interface PuniDashboardReachResource {
  /** What a command run on the node over SSH printed, each word quoted as for `node ssh`. */
  answerOf(
    destination: readonly string[],
    command: readonly string[],
    cwd: string,
  ):
    | {
        readonly kind: 'exited';
        readonly exitCode: number | null;
        readonly stdout: string;
        readonly stderr: string;
      }
    | { readonly kind: 'unstarted'; readonly reason: string };
  /** Runs ssh with `argv` on this terminal until it ends, holding its forward that long. */
  holdForward(argv: readonly string[], cwd: string): PuniAttachedProcessOutcome;
  /** Whether something on this machine listens on `port`; unknown where the kernel does not say. */
  portUse(port: number): 'in use' | 'free' | 'unknown';
}

export interface PuniOpsDashboardOutcome {
  readonly kind: 'forwarded';
  readonly dashboard: PuniDashboardName;
  readonly node: string;
  readonly address: string;
  readonly exitCode: number;
}

export interface PuniDashboards {
  /** Forwards a dashboard to this machine's loopback until the forward ends, which ends the call. */
  openDashboard(cwd: string, input: PuniOpsDashboardInput): PuniOpsDashboardOutcome | PuniCallStop;
}

export interface PuniOpsRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly workflowCatalog: PuniWorkflowCatalog;
  readonly traceSender: PuniTraceSender;
}

type PuniOpsSshInput = Omit<PuniOpsSshRequest, 'kind'>;

type PuniOpsK3sInput = Omit<PuniOpsK3sRequest, 'kind'>;

export type PuniOpsK9sInput = Omit<PuniOpsK9sRequest, 'kind'>;

export type PuniOpsDashboardInput = Omit<PuniOpsDashboardRequest, 'kind'>;

export type PuniOpsConvergeInput = Omit<PuniOpsConvergeRequest, 'kind'>;

/** A finished apply returns the records-relative path of its published verification receipt. */
export type PuniConvergeRunStatus =
  | { readonly status: 'done'; readonly receipt: string }
  | {
      readonly status: 'waiting';
      readonly digest: string;
      readonly pause: string;
      readonly yesIgnored?: string | undefined;
    }
  | { readonly status: 'failed' | 'blocked'; readonly task: string; readonly reason: string };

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

export type PuniOpsVerifyInput = Omit<PuniOpsVerifyRequest, 'kind' | 'json'>;

export type PuniOpsNodeListInput = Omit<PuniOpsNodeListRequest, 'kind' | 'json'>;

/**
 * A node is configured just right when its play previews with no change, every case of its type
 * passes and nothing on it is outside its inventory's lists.
 */
export interface PuniOpsVerifyOutcome {
  readonly node: string;
  readonly justRight: boolean;
  readonly preview: {
    /** The changes that are drift: any fails verify. */
    readonly changed: readonly string[];
    /** The changes that are upkeep, noted only: see `upkeepTasks`. */
    readonly upkeep: readonly string[];
    readonly failed?: string | undefined;
    readonly log: string;
  };
  readonly cases: readonly PuniCaseVerdict[];
  readonly inventory: readonly PuniInventoryVerdict[];
  /** Why the verify play itself failed. */
  readonly failed?: string | undefined;
  /** What proves the type beside the cases: scripts run by hand on a test VM. */
  readonly scenarios: readonly PuniScenario[];
  readonly log: string;
}

/** A verify of the probes and lists alone, without the preview: how a test judges a break. */
export type PuniOpsProbed = Pick<
  PuniOpsVerifyOutcome,
  'node' | 'cases' | 'inventory' | 'failed' | 'log'
>;

export type PuniOpsTestInput = Omit<PuniOpsTestRequest, 'kind' | 'json'>;

/** Each type's test, full or quick, the stamp it wrote and its progress file. */
export interface PuniOpsTestOutcome {
  readonly runs: readonly (PuniInfraTestRun & {
    readonly scope: PuniInfraTestScope;
    /** A quick test's: the commit it compared against, and the breaks the change selected. */
    readonly quick?: { readonly base: string; readonly selected: string } | undefined;
    readonly stamp: string;
    readonly progress: string;
    readonly commit: string;
    readonly tree: string;
  })[];
}

/** Where `puni dash ops vm test` keeps its stamps, progress and scripts' output. */
export interface PuniInfraTestRecordsResource {
  stampPath(type: PuniNodeType, scope: PuniInfraTestScope): string;
  /** The type's stamp file's text, full or quick, or undefined when it has none. */
  stampText(type: PuniNodeType, scope: PuniInfraTestScope): string | undefined;
  writeStamp(stamp: PuniInfraTestStamp): string;
  /** Starts a type's progress file afresh; each line written to it is stamped with the time. */
  progress(type: PuniNodeType): { readonly path: string; readonly write: (line: string) => void };
  /** Runs `bash PATH ARGS...` of `infra/ansible`, its whole output kept in a private log. */
  runScript(
    ansible: string,
    path: string,
    args: readonly string[],
    what: string,
  ): Promise<PuniScriptRun>;
  readAnsibleFile(ansible: string, path: string): string;
  /** Writes a file only its owner reads, such as test vars holding a test VM's keys. */
  writePrivate(path: string, text: string): void;
  now(): Date;
  /** Waits `seconds`, as a test waits for a VM's timer. */
  pause(seconds: number): Promise<void>;
}

type PuniOpsVmUpInput = Omit<PuniOpsVmUpRequest, 'kind'>;

type PuniOpsVmDownInput = Omit<PuniOpsVmDownRequest, 'kind'>;

type PuniOpsCertsCaInput = Omit<PuniOpsCertsCaRequest, 'kind'>;

type PuniOpsCertsIssueInput = PuniCertificateSpec;

/**
 * Each `puni dash ops` command's request, the input its service takes and the output it answers;
 * those of `puni dash ops services` are PuniOpsServicesSignatures.
 */
export interface PuniOpsCommandSignatures extends PuniOpsServicesSignatures {
  readonly 'dash ops node list': {
    readonly request: PuniOpsNodeListRequest;
    readonly input: PuniOpsNodeListInput;
    readonly output: PuniOpsNodeListOutcome;
  };
  readonly 'dash ops node ssh': {
    readonly request: PuniOpsSshRequest;
    readonly input: PuniOpsSshInput;
    readonly output: PuniAttachedProcessExited;
  };
  readonly 'dash ops k3s': {
    readonly request: PuniOpsK3sRequest;
    readonly input: PuniOpsK3sInput;
    readonly output: PuniAttachedProcessExited;
  };
  readonly 'dash ops k9s': {
    readonly request: PuniOpsK9sRequest;
    readonly input: PuniOpsK9sInput;
    readonly output: PuniAttachedProcessExited;
  };
  readonly 'dash ops dashboard': {
    readonly request: PuniOpsDashboardRequest;
    readonly input: PuniOpsDashboardInput;
    readonly output: PuniOpsDashboardOutcome;
  };
  readonly 'dash ops node converge': {
    readonly request: PuniOpsConvergeRequest;
    readonly input: PuniOpsConvergeInput;
    readonly output: PuniOpsConvergeOutcome;
  };
  readonly 'dash ops node verify': {
    readonly request: PuniOpsVerifyRequest;
    readonly input: PuniOpsVerifyInput;
    readonly output: PuniOpsVerifyOutcome;
  };
  readonly 'dash ops vm test': {
    readonly request: PuniOpsTestRequest;
    readonly input: PuniOpsTestInput;
    readonly output: PuniOpsTestOutcome;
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

export type PuniOpsCommandBindings = PuniCommandBindingTable<PuniOpsCommandSignatures>;

export interface PuniOpsExports {
  readonly dashOpsServices: PuniServiceTable<PuniOpsCommandSignatures>;
  readonly dashOpsConvergeHost: PuniConvergeHost;
}
