import type { PuniAuthorityName, PuniCertificateSpec, PuniIssuedCertificate } from './certificates';
import type {
  PuniCallStop,
  PuniServiceCallActor,
  PuniServiceTable,
} from '@puni-monorepo/shared-service';
import type { PuniTraceSender, PuniWorkflowCatalog } from '@puni-monorepo/shared-workflow';
import type { PuniNodeType } from './nodes';
import type {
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

export interface PuniOpsSshRequest {
  readonly kind: 'dash ops ssh';
  readonly node: string;
  readonly command: readonly string[];
}

export interface PuniOpsK3sRequest {
  readonly kind: 'dash ops k3s';
  readonly args: readonly string[];
}

/** One node of an inventory. Each release is the owner's act, committed to the records. */
export interface PuniOpsNode {
  readonly name: string;
  readonly ssh: string;
  readonly roles: readonly string[];
  readonly type?: PuniNodeType | undefined;
  readonly test?: true | undefined;
  readonly released?: true | undefined;
  readonly proxyRootReleased?: true | undefined;
}

export interface PuniOpsConvergeRequest {
  readonly kind: 'dash ops converge';
  readonly node: string;
  readonly testVms: boolean;
  readonly vars?: string | undefined;
  readonly apply: boolean;
  readonly yes: boolean;
  readonly state?: string | undefined;
}

export interface PuniOpsVmUpRequest {
  readonly kind: 'dash ops vm up';
  readonly name: string;
  readonly port: number;
}

export interface PuniOpsCertsCaRequest {
  readonly kind: 'dash ops certs ca';
  readonly authority: PuniAuthorityName;
}

export interface PuniOpsCertsIssueRequest extends PuniCertificateSpec {
  readonly kind: 'dash ops certs issue';
}

export interface PuniOpsVmDownRequest {
  readonly kind: 'dash ops vm down';
  readonly target: { readonly name: string } | { readonly all: true };
}

export interface PuniNodeInventoryResource {
  find(files: PuniCheckoutFiles, name: string): PuniOpsNode;
  findByRole(files: PuniCheckoutFiles, role: string): PuniOpsNode;
  /** Every node in it must be a test machine whose SSH alias is its name. */
  findTestVm(directory: string, name: string): PuniOpsNode;
}

/** Each runs under QEMU with KVM inside a container, so nothing is installed on this machine. */
export interface PuniTestVmsResource {
  directory(): string;
  /**
   * A VM with no disk yet is a new machine, so SSH first forgets any host key it knew for that
   * port.
   */
  up(ansible: string, name: string, port: number): void;
  down(name: string): void;
  downAll(): readonly string[];
}

/** Runs one commit's playbooks, never the working tree; one container per node at a time. */
export interface PuniConvergeControllerResource {
  collector(): Promise<string>;
  pin(cwd: string): string;
  node(target: PuniConvergeTarget): PuniConvergeNode;
  check(target: PuniConvergeTarget, commit: string, signal?: AbortSignal): Promise<void>;
  /** An apply re-reads the node and asks `refusalToApply` before Ansible starts. */
  play(
    target: PuniConvergeTarget,
    run: PuniConvergePlayOptions,
    actor: PuniServiceCallActor['kind'],
  ): Promise<PuniConvergePlayReport>;
  newRunState(node: string): string;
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

export interface PuniOpsRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly workflowCatalog: PuniWorkflowCatalog;
  readonly traceSender: PuniTraceSender;
}

export type PuniOpsSshInput = Omit<PuniOpsSshRequest, 'kind'>;

export type PuniOpsK3sInput = Omit<PuniOpsK3sRequest, 'kind'>;

export type PuniOpsConvergeInput = Omit<PuniOpsConvergeRequest, 'kind'>;

export type PuniConvergeRunStatus =
  | { readonly status: 'done' }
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

export type PuniOpsVmUpInput = Omit<PuniOpsVmUpRequest, 'kind'>;

export type PuniOpsVmDownInput = Omit<PuniOpsVmDownRequest, 'kind'>;

export type PuniOpsCertsCaInput = Omit<PuniOpsCertsCaRequest, 'kind'>;

export type PuniOpsCertsIssueInput = PuniCertificateSpec;

export interface PuniOpsCommandSignatures {
  readonly 'dash ops ssh': {
    readonly request: PuniOpsSshRequest;
    readonly input: PuniOpsSshInput;
    readonly output: PuniAttachedProcessExited;
  };
  readonly 'dash ops k3s': {
    readonly request: PuniOpsK3sRequest;
    readonly input: PuniOpsK3sInput;
    readonly output: PuniAttachedProcessExited;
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

export type PuniOpsCommandBindings = PuniCommandBindingTable<PuniOpsCommandSignatures>;

export interface PuniOpsExports {
  readonly dashOpsServices: PuniServiceTable<PuniOpsCommandSignatures>;
  readonly dashOpsConvergeHost: PuniConvergeHost;
}
