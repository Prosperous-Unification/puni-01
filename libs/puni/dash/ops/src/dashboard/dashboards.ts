import { parseAllDocuments } from 'yaml';
import { isRecord } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import { quoteForPosixShell } from '../nodes';

export const dashboardNames = ['argocd', 'workflows'] as const;

export type PuniDashboardName = (typeof dashboardNames)[number];

/** Where a dashboard's server answers in the cluster, and the account that logs in to it. */
export interface PuniDashboardPlace {
  readonly product: string;
  readonly namespace: string;
  readonly service: string;
  /** The service's port, which serves HTTPS with the server's own certificate. */
  readonly servicePort: number;
  readonly localPort: number;
  /** For Argo CD, the account and the Secret its password is kept in; for Argo Workflows, the service account a token is made for. */
  readonly login:
    | { readonly kind: 'password'; readonly account: string; readonly keptIn: string }
    | { readonly kind: 'token'; readonly serviceAccount: string };
}

export const argoCdSettingsPath = 'infra/ansible/roles/argocd/vars/main.yml';

/** Argo Workflows' server on 2746, in the namespace infra/cluster/platform/argo-workflows sets, and the read-only account its unit makes. */
export const argoWorkflowsPlace: PuniDashboardPlace = {
  product: 'Argo Workflows',
  namespace: 'argo-workflows',
  service: 'argo-server',
  servicePort: 2746,
  localPort: 2746,
  login: { kind: 'token', serviceAccount: 'dashboard-viewer' },
};

const workflowsTokenLifetime = '8h';

/** Argo CD's place: the argocd role's namespace and viewer, and the makers' argocd-server on 443. */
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

export function clusterAddressCommand(place: PuniDashboardPlace): readonly string[] {
  return [
    'sudo',
    '-n',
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

function isAddressLiteral(text: string): boolean {
  const ipv4 = text.split('.');
  if (ipv4.length === 4) {
    return ipv4.every((part) => /^(0|[1-9][0-9]{0,2})$/u.test(part) && Number(part) <= 255);
  }
  return /^[0-9a-f:]+$/iu.test(text) && text.includes(':');
}

/** The node's answer to {@link clusterAddressCommand}: an address, the dashboard missing, or why neither. */
export function clusterAddressOf(
  answer: { readonly exitCode: number | null; readonly stdout: string; readonly stderr: string },
  place: PuniDashboardPlace,
  node: string,
):
  | { readonly kind: 'address'; readonly address: string }
  | { readonly kind: 'not installed'; readonly reason: string }
  | { readonly kind: 'unread'; readonly reason: string } {
  if (answer.exitCode !== 0) {
    if (/\(NotFound\): services "/u.test(answer.stderr)) {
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

export function localAddressOf(port: number): string {
  return `https://127.0.0.1:${String(port)}`;
}

/** Run on the node as the SSH user, who reads the cluster by passwordless sudo: prints where and how to log in, then waits; Ctrl-C or a hang-up ends it with 0. */
export function loginScript(place: PuniDashboardPlace, port: number): string {
  const kubectl = `sudo -n k3s kubectl --namespace ${quoteForPosixShell(place.namespace)}`;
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

/** ssh's arguments: the forward on 127.0.0.1 alone, ssh ends without it, and a terminal ties the session to it. */
export function forwardArguments(
  destination: readonly string[],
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
    ...destination,
    '--',
    ...['sh', '-c', script].map(quoteForPosixShell),
  ];
}

const listening = '0A';

/** Whether a socket in /proc/net/tcp or tcp6 listens on `port` at any address, so the refusal can name it. */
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
