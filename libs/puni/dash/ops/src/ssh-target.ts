import type { PuniSshTarget } from '@puni-monorepo/shared-converge';

/** A name is never one, since what it points at can change. */
export function isLoopbackAddress(address: string): boolean {
  const ipv4 = address.split('.');
  if (ipv4.length === 4 && ipv4.every((part) => /^(0|[1-9][0-9]{0,2})$/u.test(part))) {
    return ipv4[0] === '127' && ipv4.every((part) => Number(part) <= 255);
  }
  return /^(?:0{0,4}:){2,7}0{0,3}1$/u.test(address);
}

function settingOf(sshG: string, key: string): string | undefined {
  const line = sshG.split('\n').find((candidate) => candidate.startsWith(`${key} `));
  return line?.slice(key.length + 1).trim();
}

export function hostnameOf(sshG: string): string | undefined {
  return settingOf(sshG, 'hostname');
}

/** Test VMs are local, so loopback only; a jump host or proxy hides where SSH connects. */
export function readSshTarget(
  alias: string,
  sshG: string,
): { readonly target: PuniSshTarget } | { readonly refused: string } {
  const jump = settingOf(sshG, 'proxyjump');
  if (jump !== undefined && jump !== 'none') {
    return { refused: `the SSH alias ${alias} goes through the jump host ${jump}` };
  }
  const proxy = settingOf(sshG, 'proxycommand');
  if (proxy !== undefined && proxy !== 'none') {
    return { refused: `the SSH alias ${alias} connects through a proxy command` };
  }
  const address = settingOf(sshG, 'hostname');
  const port = Number(settingOf(sshG, 'port'));
  const user = settingOf(sshG, 'user');
  if (address === undefined || !Number.isInteger(port) || user === undefined) {
    return { refused: `ssh -G ${alias} printed no hostname, port or user` };
  }
  if (!isLoopbackAddress(address)) {
    return {
      refused: `the SSH alias ${alias} points at ${address}, which is not a loopback address, where every test VM is`,
    };
  }
  return { target: { address, port, user } };
}

/** A real node may be behind a jump host: SSH checks the node's own key in the user's known hosts. */
export function readKnownHost(
  alias: string,
  sshG: string,
):
  | {
      readonly target: PuniSshTarget;
      readonly jump?: string | undefined;
      readonly host: string;
      readonly files: readonly string[];
    }
  | { readonly refused: string } {
  const address = settingOf(sshG, 'hostname');
  const port = Number(settingOf(sshG, 'port'));
  const user = settingOf(sshG, 'user');
  if (address === undefined || !Number.isInteger(port) || user === undefined) {
    return { refused: `ssh -G ${alias} printed no hostname, port or user` };
  }
  const proxy = settingOf(sshG, 'proxycommand');
  if (proxy !== undefined && proxy !== 'none') {
    return {
      refused: `the SSH alias ${alias} connects through a proxy command, which converge does not carry into its controller; use ProxyJump`,
    };
  }
  const files = (settingOf(sshG, 'userknownhostsfile') ?? '').split(' ').filter(Boolean);
  if (files.length === 0) {
    return { refused: `ssh -G ${alias} names no known hosts file of the user's` };
  }
  const jump = settingOf(sshG, 'proxyjump');
  const keyAlias = settingOf(sshG, 'hostkeyalias');
  const host =
    keyAlias !== undefined && keyAlias !== 'none'
      ? keyAlias
      : port === 22
        ? address
        : `[${address}]:${String(port)}`;
  return {
    target: { address, port, user },
    ...(jump === undefined || jump === 'none' ? {} : { jump }),
    host,
    files,
  };
}

/**
 * The entries of `ssh-keygen -F` output SSH would accept: each "[@cert-authority ]type key",
 * without the host pattern; a revoked key is left out, and a line it cannot read is an error.
 */
export function readKnownHostLines(
  stdout: string,
): { readonly entries: readonly string[] } | { readonly refused: string } {
  const entries: string[] = [];
  for (const line of stdout.split('\n')) {
    const fields = line.trim().split(/\s+/u);
    if (fields[0] === undefined || fields[0] === '' || fields[0].startsWith('#')) continue;
    const marker = fields[0].startsWith('@') ? fields.shift() : undefined;
    if (marker === '@revoked') continue;
    const [, type, key] = fields;
    if (
      (marker !== undefined && marker !== '@cert-authority') ||
      type === undefined ||
      key === undefined
    ) {
      return { refused: `a known hosts line cannot be read: ${line.trim().slice(0, 80)}` };
    }
    entries.push(`${marker === undefined ? '' : `${marker} `}${type} ${key}`);
  }
  return { entries };
}
