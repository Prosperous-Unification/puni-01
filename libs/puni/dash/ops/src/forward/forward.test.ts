import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';

const socket = '/run/user/1000/puni/k9s-alpha.sock';

// eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
const loadForward = () => import('./forward');
// eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
const loadLocalPorts = () => import('./local-ports.resource');

test("[p20] forward: a test VM's destination reads the test VMs' ssh_config", async () => {
  const { destinationOf } = await loadForward();
  expect(destinationOf({ ssh: 'alpha-alias' })).toEqual(['alpha-alias']);
  expect(destinationOf({ ssh: 'm1plat1' }, '/home/o/.local/state/puni/test-vms')).toEqual([
    '-F',
    '/home/o/.local/state/puni/test-vms/ssh_config',
    'm1plat1',
  ]);
});

test('[p20] forward: the control master forwards loopback to loopback and fails when it cannot listen', async () => {
  const { controlMasterArguments } = await loadForward();
  const argv = controlMasterArguments(socket, ['-F', '/t/ssh_config', 'm1plat1'], {
    localPort: 20000,
    remoteHost: '127.0.0.1',
    remotePort: 6443,
  });
  expect(argv).toEqual([
    'ssh',
    '-f',
    '-N',
    '-M',
    '-S',
    socket,
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    'ServerAliveInterval=30',
    '-L',
    '127.0.0.1:20000:127.0.0.1:6443',
    '-F',
    '/t/ssh_config',
    'm1plat1',
  ]);
});

test('[p20] forward: a remote command through the master quotes each word', async () => {
  const { controlQueryArguments, controlExitArguments } = await loadForward();
  expect(
    controlQueryArguments(socket, ['alpha-alias'], ['sudo', '-n', 'cat', "it's; rm -rf /"]),
  ).toEqual([
    'ssh',
    '-S',
    socket,
    'alpha-alias',
    '--',
    "'sudo'",
    "'-n'",
    "'cat'",
    "'it'\\''s; rm -rf /'",
  ]);
  expect(controlExitArguments(socket, ['alpha-alias'])).toEqual([
    'ssh',
    '-S',
    socket,
    '-O',
    'exit',
    'alpha-alias',
  ]);
});

test("[p20] forward: ssh's listen failure reads as the port taken", async () => {
  const { isPortTakenFailure } = await loadForward();
  expect(
    [
      'bind [127.0.0.1]:20000: Address already in use\nchannel_setup_fwd_listener_tcpip: cannot listen to port: 20000\nCould not request local forwarding.\n',
      'Error: cannot listen to port: 20000\n',
      'ssh: connect to host 192.0.2.1 port 22: Connection refused\n',
      '',
    ].map(isPortTakenFailure),
  ).toEqual([true, true, false, false]);
});

test('[p20] forward: the master is checked through its socket', async () => {
  const { controlCheckArguments } = await loadForward();
  expect(controlCheckArguments(socket, ['-F', '/t/ssh_config', 'm1plat1'])).toEqual([
    'ssh',
    '-S',
    socket,
    '-O',
    'check',
    '-F',
    '/t/ssh_config',
    'm1plat1',
  ]);
});

test('[p20] forward: a check answer reads as alive, absent or unknown', async () => {
  const { masterStateOf } = await loadForward();
  const exited = (exitCode: number | null, stderr: string) =>
    masterStateOf({ kind: 'exited', exitCode, stderr });
  expect([
    exited(0, 'Master running (pid=4242)\r\n'),
    exited(255, `Control socket connect(${socket}): No such file or directory\r\n`),
    exited(255, `Control socket connect(${socket}): Connection refused\r\n`),
    exited(255, `Control socket connect(${socket}): Permission denied\r\n`),
    exited(null, ''),
    masterStateOf({ kind: 'unstarted' }),
  ]).toEqual(['alive', 'absent', 'absent', 'unknown', 'unknown', 'unknown']);
});

test('[p20] forward: a remote IPv6 host is bracketed and the local end is always loopback', async () => {
  const { localForwardArgument } = await loadForward();
  expect(
    [
      { localPort: 20001, remoteHost: '2001:db8::7', remotePort: 443 },
      { localPort: 20002, remoteHost: '::1', remotePort: 6443 },
      { localPort: 20003, remoteHost: '192.0.2.12', remotePort: 8443 },
    ].map(localForwardArgument),
  ).toEqual([
    '127.0.0.1:20001:[2001:db8::7]:443',
    '127.0.0.1:20002:[::1]:6443',
    '127.0.0.1:20003:192.0.2.12:8443',
  ]);
});

test('[p20] local ports: a free port is free and a bound one is in use', async () => {
  const { createLocalPorts } = await loadLocalPorts();
  const localPorts = createLocalPorts({
    fileSystem: { exists: existsSync, readText: (path) => readFileSync(path, 'utf8') },
  });
  const listener = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { drain() {} } });
  try {
    expect(localPorts.portUse(listener.port)).toBe('in use');
    const free = localPorts.freePort();
    if (!('port' in free)) throw new Error(free.problem);
    expect(free.port).not.toBe(listener.port);
    expect(localPorts.portUse(free.port)).toBe('free');
    // ssh binds the chosen port itself; until then nothing holds it, so binding it here succeeds.
    Bun.listen({ hostname: '127.0.0.1', port: free.port, socket: { drain() {} } }).stop(true);
  } finally {
    listener.stop(true);
  }
  const bare = createLocalPorts({ fileSystem: { exists: () => false, readText: () => '' } });
  expect([bare.portUse(20000), bare.freePort()]).toEqual([
    'unknown',
    { problem: 'this host has neither /proc/net/tcp nor /proc/net/tcp6 to read port use from' },
  ]);
});
