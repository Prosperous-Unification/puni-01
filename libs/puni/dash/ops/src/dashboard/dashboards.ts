import { parseAllDocuments } from 'yaml';
import { isRecord } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import { quoteForPosixShell } from '../nodes';

/** The dashboards `puni dash ops dashboard` opens: Argo CD's and Argo Workflows'. */
export const dashboardNames = ['argocd', 'workflows'] as const;

export type PuniDashboardName = (typeof dashboardNames)[number];

/** Where a dashboard's server answers in the cluster, and the account that logs in to it. */
export interface PuniDashboardPlace {
  readonly product: string;
  readonly namespace: string;
  readonly service: string;
  /** The service's port, which serves HTTPS with the server's own certificate. */
  readonly servicePort: number;
  /** The port on this machine's loopback the forward listens on, unless another is given. */
  readonly localPort: number;
  /** For Argo CD, the account and the Secret its password is kept in; for Argo Workflows, the service account a token is made for. */
  readonly login:
    | { readonly kind: 'password'; readonly account: string; readonly keptIn: string }
    | { readonly kind: 'token'; readonly serviceAccount: string };
}

/** Where the argocd role keeps its constants, which the role and this command read alike. */
export const argoCdSettingsPath = 'infra/ansible/roles/argocd/vars/main.yml';

/**
 * Argo Workflows' server and its read-only service account, which its platform unit makes: its
 * makers' install names the namespace argo and the service argo-server on 2746.
 */
export const argoWorkflowsPlace: PuniDashboardPlace = {
  product: 'Argo Workflows',
  namespace: 'argo',
  service: 'argo-server',
  servicePort: 2746,
  localPort: 2746,
  login: { kind: 'token', serviceAccount: 'dashboard-viewer' },
};

/** How long a token for the Argo Workflows dashboard lasts. */
export const workflowsTokenLifetime = '8h';

/**
 * Argo CD's place from the argocd role's constants: its namespace and viewer. The service is the
 * makers' argocd-server, whose 443 serves the dashboard.
 */
export function argoCdPlaceOf(
  settingsText: string,
): { readonly place: PuniDashboardPlace } | { readonly problem: string } {
  let parsed: unknown;
  try {
    parsed = parseAllDocuments(settingsText, { version: '1.1' })
      .map((document) => document.toJS() as unknown)
      .find((value) => value !== null);
  } catch (caught) {
    return { problem: `is not YAML: ${describeCause(caught)}` };
  }
  if (!isRecord(parsed)) return { problem: 'does not define its constants as a mapping' };
  const namespace = parsed['argocd_namespace'];
  const viewer = parsed['argocd_viewer'];
  if (typeof namespace !== 'string' || namespace === '') {
    return { problem: 'names no argocd_namespace' };
  }
  if (
    !isRecord(viewer) ||
    typeof viewer['account'] !== 'string' ||
    typeof viewer['kept_in'] !== 'string'
  ) {
    return { problem: 'names no argocd_viewer with an account and kept_in' };
  }
  return {
    place: {
      product: 'Argo CD',
      namespace,
      service: 'argocd-server',
      servicePort: 443,
      localPort: 8443,
      login: { kind: 'password', account: viewer['account'], keptIn: viewer['kept_in'] },
    },
  };
}

/** The kubectl call, on the node, that prints the address of a dashboard's service in the cluster. */
export function clusterAddressCommand(place: PuniDashboardPlace): readonly string[] {
  return [
    'k3s',
    'kubectl',
    '--namespace',
    place.namespace,
    'get',
    'service',
    place.service,
    '-o',
    'jsonpath={.spec.clusterIP}',
  ];
}

/** An IP literal, of either family: a name, or `None` for a headless service, is not one. */
function isAddressLiteral(text: string): boolean {
  const ipv4 = text.split('.');
  if (ipv4.length === 4) {
    return ipv4.every((part) => /^(0|[1-9][0-9]{0,2})$/u.test(part) && Number(part) <= 255);
  }
  return /^[0-9a-f:]+$/iu.test(text) && text.includes(':');
}

/**
 * What the node answered to {@link clusterAddressCommand}: the service's address, the dashboard
 * missing (kubectl's NotFound), or why the answer is no address.
 */
export function clusterAddressOf(
  answer: { readonly exitCode: number | null; readonly stdout: string; readonly stderr: string },
  place: PuniDashboardPlace,
  node: string,
):
  | { readonly kind: 'address'; readonly address: string }
  | { readonly kind: 'not installed'; readonly reason: string }
  | { readonly kind: 'unread'; readonly reason: string } {
  if (answer.exitCode !== 0) {
    if (/\(NotFound\)/u.test(answer.stderr)) {
      return {
        kind: 'not installed',
        reason: `${place.product} is not installed on ${node}: the namespace ${place.namespace} has no service ${place.service}`,
      };
    }
    return {
      kind: 'unread',
      reason: `kubectl on ${node} exited ${String(answer.exitCode)} reading the service ${place.service}: ${answer.stderr.trim()}`,
    };
  }
  const address = answer.stdout.trim();
  if (!isAddressLiteral(address)) {
    return {
      kind: 'unread',
      reason: `the service ${place.service} in ${place.namespace} on ${node} has no cluster address but ${JSON.stringify(address)}`,
    };
  }
  return { kind: 'address', address };
}

/** The address a person opens: the forward listens on loopback alone. */
export function localAddressOf(port: number): string {
  return `https://127.0.0.1:${String(port)}`;
}

/**
 * The script the forward's session runs on the node as root: it reads the login, says where to
 * open the dashboard and how to log in, then waits on a terminal of its own: Ctrl-C there, or the
 * hang-up of a lost connection, ends it with 0, and nothing of it is left on the node.
 */
export function loginScript(place: PuniDashboardPlace, port: number): string {
  const kubectl = `k3s kubectl --namespace ${quoteForPosixShell(place.namespace)}`;
  const where = `${place.product} answers at ${localAddressOf(port)}; its certificate is its own, so the browser asks once.`;
  const reading =
    place.login.kind === 'password'
      ? [
          `encoded=$(${kubectl} get secret ${quoteForPosixShell(place.login.keptIn)} -o 'jsonpath={.data.password}')`,
          'password=$(printf %s "$encoded" | base64 -d)',
          `test -n "$password" || { echo 'the password kept in the Secret is empty' >&2; exit 1; }`,
          `printf '%s\\n' ${quoteForPosixShell(where)}`,
          `printf '%s %s\\n' ${quoteForPosixShell(`Log in as ${place.login.account} with the password`)} "$password"`,
        ]
      : [
          `token=$(${kubectl} create token ${quoteForPosixShell(place.login.serviceAccount)} --duration ${workflowsTokenLifetime})`,
          `test -n "$token" || { echo 'no token was made' >&2; exit 1; }`,
          `printf '%s\\n' ${quoteForPosixShell(where)} ${quoteForPosixShell('Paste this in its login box as it is; it can only read, and ends in eight hours:')}`,
          `printf 'Bearer %s\\n' "$token"`,
        ];
  return [
    'set -eu',
    ...reading,
    `printf '%s\\n' 'Ctrl-C ends the forward.'`,
    "trap 'exit 0' INT HUP TERM",
    'while :; do sleep 1; done',
    '',
  ].join('\n');
}

/**
 * ssh's arguments for the forward: on 127.0.0.1 alone, so nothing outside this machine reaches
 * it; ssh ends rather than run without it, and a terminal on the node ties its session to it.
 */
export function forwardArguments(
  destination: string,
  forward: { readonly localPort: number; readonly address: string; readonly servicePort: number },
  script: string,
): readonly string[] {
  const target = forward.address.includes(':') ? `[${forward.address}]` : forward.address;
  return [
    'ssh',
    '-tt',
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    'ServerAliveInterval=30',
    '-L',
    `127.0.0.1:${String(forward.localPort)}:${target}:${String(forward.servicePort)}`,
    destination,
    '--',
    ...['sh', '-c', script].map(quoteForPosixShell),
  ];
}

/** TCP's listening state in /proc/net/tcp and tcp6. */
const listening = '0A';

/**
 * Whether a socket of the kernel's TCP tables (the text of /proc/net/tcp and tcp6) listens on
 * `port` at any address: one on another address would not stop the forward, but it is named.
 */
export function isPortListened(tables: readonly string[], port: number): boolean {
  return tables.some((table) =>
    table
      .split('\n')
      .slice(1)
      .some((line) => {
        const [, local, , state] = line.trim().split(/\s+/u);
        const hexPort = local?.split(':').at(-1);
        return state === listening && hexPort !== undefined && parseInt(hexPort, 16) === port;
      }),
  );
}
