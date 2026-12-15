import { testVmRoot } from '../vm-root';
import { at, jsonOnVm, onVm } from './cluster';

/** The port every target of the scenario "ci fence" answers on. */
export const targetPort = 8099;
const listener = 'puni-ci-scenario-listener';
const closedListener = 'puni-ci-scenario-closed';
const directory = '/run/puni-ci-scenario';
// The closed addresses stand on another host, as a private network's and the metadata address
// do: a network namespace behind a veth, which the node routes to. The node's side holds an
// address of its own, unused on the VM, for the pods' masquerade.
const netns = 'puni-fence';
const link = 'puni-fence0';
const linkAddress = '203.0.113.254';

/**
 * In each network that the fence of ci closes and a host may hold, the address ending .169.254:
 * among them the metadata address, and one of each private network, the tailnet's included.
 */
export function closedAddresses(vm: string): readonly string[] {
  const egress = at(jsonOnVm(vm, '--namespace', 'ci', 'get', 'networkpolicy', 'fence'), 'spec');
  const rules = at(egress, 'egress');
  const networks = (Array.isArray(rules) ? (rules as unknown[]) : [])
    .flatMap((rule) => {
      const peers = at(rule, 'to');
      return Array.isArray(peers) ? (peers as unknown[]) : [];
    })
    .flatMap((peer) => {
      const except = at(peer, 'ipBlock', 'except');
      return Array.isArray(except) ? (except as unknown[]).map(String) : [];
    });
  return networks.flatMap((network) => {
    const [first = '', second = '', , , prefix = ''] = network.split(/[./]/u);
    if (Number(prefix) > 16) throw new Error(`the fence closes ${network}, narrower than a /16`);
    const unicast = !['0', '127'].includes(first) && Number(first) < 224;
    return unicast ? [`${first}.${second}.169.254`] : [];
  });
}

/** The node's private address and its public ones, on the interfaces the test vars name. */
export async function classifiedAddresses(
  vm: string,
): Promise<{ readonly privateAddress: string; readonly publics: ReadonlySet<string> }> {
  const vars: unknown = await Bun.file(new URL('test-vars.json', import.meta.url)).json();
  const devices = at(vars, 'platform_host_public_interfaces');
  const device = at(vars, 'platform_host_private_interface');
  if (!Array.isArray(devices) || devices.length === 0 || typeof device !== 'string') {
    throw new Error(
      'tests/plat/test-vars.json names no platform_host_public_interfaces or private interface',
    );
  }
  const show = (name: unknown) =>
    onVm(vm, ['ip', '-4', '-o', 'addr', 'show', 'dev', String(name), 'scope', 'global'])
      .split('\n')
      .map((line) => (line.trim().split(/\s+/u)[3] ?? '').replace(/\/\d+$/u, ''))
      .filter((address) => address !== '');
  const publics = new Set(devices.flatMap(show));
  const [privateAddress] = show(device);
  if (publics.size === 0) throw new Error(`${devices.join(', ')} hold no address on ${vm}`);
  if (privateAddress === undefined) throw new Error(`${device} holds no address on ${vm}`);
  return { privateAddress, publics };
}

/** A listener on every address of the node, and one at the closed addresses beside it. */
export function serveTargets(vm: string, closed: readonly string[]): void {
  const serve = (unit: string, prefix: string) =>
    `systemd-run --quiet --collect --unit=${unit} ${prefix}python3 -m http.server ${String(targetPort)} --bind 0.0.0.0 --directory ${directory}`;
  onVm(vm, [
    'bash',
    '-c',
    [
      'set -eu',
      `mkdir -p ${directory} && echo answered > ${directory}/index.html`,
      `ip netns add ${netns}`,
      `ip link add ${link} type veth peer name peer0 netns ${netns}`,
      `ip addr add ${linkAddress}/32 dev ${link}`,
      `ip link set ${link} up`,
      `ip -n ${netns} link set lo up`,
      `ip -n ${netns} link set peer0 up`,
      `ip -n ${netns} route add ${linkAddress}/32 dev peer0`,
      `ip -n ${netns} route add default via ${linkAddress} dev peer0`,
      ...closed.flatMap((address) => [
        `ip -n ${netns} addr add ${address}/32 dev peer0`,
        `ip route replace ${address}/32 dev ${link} src ${linkAddress}`,
      ]),
      serve(listener, ''),
      serve(closedListener, `ip netns exec ${netns} `),
    ].join('\n'),
  ]);
}

/** Takes away what serveTargets made, whatever of it there is. */
export function unserveTargets(vm: string): void {
  testVmRoot(vm, ['systemctl', 'stop', listener, closedListener]);
  testVmRoot(vm, ['ip', 'netns', 'delete', netns]);
  testVmRoot(vm, ['rm', '-rf', directory]);
}
