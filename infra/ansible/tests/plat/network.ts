#!/usr/bin/env bun
import { testVmRoot } from '../vm-root';

const vm = Bun.argv[2] ?? '';

function command(executable: string, ...args: string[]): string {
  const child = testVmRoot(vm, [executable, ...args]);
  if (child.exitCode !== 0) {
    throw new Error(`${[executable, ...args].join(' ')} exited ${String(child.exitCode)}`);
  }
  return child.stdout.toString().trim();
}

const ip = (...args: string[]) => command('ip', ...args);

function pair(name: string, namespace: string, local: string, peer: string) {
  ip('netns', 'add', namespace);
  ip('link', 'add', name, 'type', 'veth', 'peer', 'name', 'peer0', 'netns', namespace);
  ip('addr', 'add', local, 'dev', name);
  ip('link', 'set', name, 'up');
  ip('-n', namespace, 'link', 'set', 'lo', 'up');
  ip('-n', namespace, 'addr', 'add', peer, 'dev', 'peer0');
  ip('-n', namespace, 'link', 'set', 'peer0', 'up');
}

/** Set up the additional interfaces on a disposable platform VM before converging it. */
function setupNetwork(): void {
  if (!/^t\d+plat\d+$/u.test(vm)) throw new Error('usage: bun network.ts TEST_PLAT_VM');
  const device = 'ens3';
  const ipv4 = ip('-4', '-o', 'addr', 'show', 'dev', device).split(/\s+/u)[3]?.split('/')[0];
  const ipv6 = ip('-6', '-o', 'addr', 'show', 'dev', device, 'scope', 'site')
    .split(/\s+/u)[3]
    ?.split('/')[0];
  if (!ipv4 || ipv4.endsWith('.99')) {
    throw new Error(`network.ts needs an IPv4 address on ${device} that is not host 99 of its /24`);
  }
  if (!ipv6)
    throw new Error(
      `network.ts needs a site IPv6 address on ${device}, as QEMU user networking gives`,
    );
  const lan4 = `${ipv4.slice(0, ipv4.lastIndexOf('.'))}.99`;
  const lan6 = `${ipv6.split('::')[0] ?? ''}::99`;

  pair('pub0', 'outside', '192.0.2.1/24', '192.0.2.2/24');
  pair('tailscale0', 'tail', '198.51.100.1/24', '198.51.100.2/24');
  pair('vethpod', 'pod', '203.0.113.1/24', '203.0.113.2/24');
  ip('-n', 'pod', 'route', 'add', 'default', 'via', '203.0.113.1');
  ip('-n', 'outside', 'route', 'add', '203.0.113.0/24', 'via', '192.0.2.1');
  command('sysctl', '-q', '-w', 'net.ipv4.ip_forward=1');

  ip('netns', 'add', 'lan');
  ip('link', 'add', 'veth-lan', 'type', 'veth', 'peer', 'name', 'peer0', 'netns', 'lan');
  ip('link', 'set', 'veth-lan', 'up');
  // The kernel keeps frames addressed to veth-lan after redirecting them to ens3.
  const mac = command('cat', '/sys/class/net/veth-lan/address');
  ip('-n', 'lan', 'link', 'set', 'lo', 'up');
  ip('-n', 'lan', 'addr', 'add', `${lan4}/24`, 'dev', 'peer0');
  ip('-n', 'lan', 'addr', 'add', `${lan6}/64`, 'dev', 'peer0', 'nodad');
  ip('-n', 'lan', 'link', 'set', 'peer0', 'up');
  ip('-n', 'lan', 'neigh', 'replace', ipv4, 'lladdr', mac, 'dev', 'peer0');
  ip('-n', 'lan', '-6', 'neigh', 'replace', ipv6, 'lladdr', mac, 'dev', 'peer0');
  const lanMac = ip('-n', 'lan', '-br', 'link', 'show', 'peer0').split(/\s+/u)[2];
  if (!lanMac) throw new Error('ip did not report the MAC address of lan/peer0');
  command('tc', 'qdisc', 'add', 'dev', 'veth-lan', 'ingress');
  command(
    'tc',
    'filter',
    'add',
    'dev',
    'veth-lan',
    'ingress',
    'matchall',
    'action',
    'mirred',
    'ingress',
    'redirect',
    'dev',
    device,
  );
  ip('route', 'add', `${lan4}/32`, 'dev', 'veth-lan');
  ip('-6', 'route', 'add', `${lan6}/128`, 'dev', 'veth-lan');
  ip('neigh', 'replace', lan4, 'lladdr', lanMac, 'dev', 'veth-lan');
  ip('-6', 'neigh', 'replace', lan6, 'lladdr', lanMac, 'dev', 'veth-lan');
  // LAN packets arrive on ens3, while routes to the LAN go through veth-lan.
  command(
    'sysctl',
    '-q',
    '-w',
    `net.ipv4.conf.${device}.rp_filter=2`,
    'net.ipv4.conf.all.rp_filter=2',
  );
  console.log(
    `private ${device} ${ipv4} ${ipv6}; public pub0; tailnet tailscale0; pod 203.0.113.2; lan ${lan4} ${lan6}`,
  );
}

try {
  setupNetwork();
} catch (error) {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
