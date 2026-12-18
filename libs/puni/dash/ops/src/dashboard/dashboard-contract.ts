import type { PuniCallStop } from '@puni-monorepo/shared-service';
import type { PuniAttachedProcessOutcome } from '@puni-monorepo/shared-command';
import type { PuniDashboardName } from './dashboards';

/** `port` is the dashboard's own unless given; `testVm` names a test VM in place of the records' k3s server. */
export type PuniOpsDashboardRequest = {
  readonly kind: 'dash ops dashboard';
  readonly dashboard: PuniDashboardName;
  readonly port?: number | undefined;
  readonly testVm?: string | undefined;
};

export type PuniOpsDashboardInput = Omit<PuniOpsDashboardRequest, 'kind'>;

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

/** The signature of `puni dash ops dashboard`, which PuniOpsCommandSignatures extends. */
export interface PuniOpsDashboardSignatures {
  readonly 'dash ops dashboard': {
    readonly request: PuniOpsDashboardRequest;
    readonly input: PuniOpsDashboardInput;
    readonly output: PuniOpsDashboardOutcome;
  };
}
