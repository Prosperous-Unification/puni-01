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
 * Whether `address` is a loopback address written as an address: IPv4 `127/8`, or IPv6 `::1`.
 * A name is never one, since what it points at can change.
 */
export function isLoopbackAddress(address: string): boolean {
  const ipv4 = address.split('.');
  if (ipv4.length === 4 && ipv4.every((part) => /^(0|[1-9][0-9]{0,2})$/u.test(part))) {
    return ipv4[0] === '127' && ipv4.every((part) => Number(part) <= 255);
  }
  return /^(?:0{0,4}:){2,7}0{0,3}1$/u.test(address);
}

/** The value of the first `key` line of `ssh -G` output, or `undefined` when it has none. */
function settingOf(sshG: string, key: string): string | undefined {
  const line = sshG.split('\n').find((candidate) => candidate.startsWith(`${key} `));
  return line?.slice(key.length + 1).trim();
}

/** The `hostname` that `ssh -G` printed: the address SSH connects to, unless a proxy is used. */
export function hostnameOf(sshG: string): string | undefined {
  return settingOf(sshG, 'hostname');
}

/**
 * Where the alias `alias` connects, read from its `ssh -G` output `sshG`, or why changes may not
 * be applied through it. In this build they may be applied only to a test VM, and test VMs are
 * always on this machine, so the address must be loopback. An alias that goes through a jump
 * host or a proxy command is refused, since then the address is not where SSH really connects.
 */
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
      refused: `the SSH alias ${alias} points at ${address}, which is not a loopback address; in this build changes are applied only to test VMs, which are always on 127.0.0.1`,
    };
  }
  return { target: { address, port, user } };
}
