import { expect, test } from 'bun:test';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeHostModule, removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';
import type { PuniFileSystem, PuniProcessRunner } from '@puni-monorepo/shared-ports';
import { DiBag } from 'di-bag';
import type { PuniOpsNode } from '../contract';
import type { PuniDashboards, PuniOpsDashboardInput } from './dashboard-contract';

const scratchDirectories = removeScratchDirectoriesAfterEach();

const repositoryRoot = join(import.meta.dir, '../../../../../..');

/** Where ssh runs: any directory there is. */
const cwd = repositoryRoot;

const node: PuniOpsNode = { name: 'alpha', ssh: 'alpha-alias', roles: ['k3s-server'] };

interface FakeAnswer {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
}

/**
 * A fake ssh: it writes its arguments, one JSON line a call, to `log`. A call without -L answers
 * `answer`; one with it listens where -L says, writes its pid to `pid` and ends by itself, as a
 * person's Ctrl-C would.
 */
function fakeSshText(log: string, pid: string, answer: FakeAnswer): string {
  return [
    `#!${process.execPath}`,
    "const { appendFileSync, writeFileSync } = require('node:fs');",
    'const args = process.argv.slice(2);',
    `appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');`,
    "const at = args.indexOf('-L');",
    'if (at === -1) {',
    `  const answer = ${JSON.stringify(answer)};`,
    '  process.stdout.write(answer.stdout);',
    '  process.stderr.write(answer.stderr);',
    '  process.exit(answer.code);',
    '}',
    "const [hostname, port] = args[at + 1].split(':');",
    'const server = Bun.listen({ hostname, port: Number(port), socket: { drain: () => undefined } });',
    `writeFileSync(${JSON.stringify(pid)}, String(process.pid));`,
    'setTimeout(() => { server.stop(true); process.exit(0); }, 300);',
    '',
  ].join('\n');
}

interface FakeSsh {
  readonly path: string;
  readonly pid: string;
  readonly calls: () => readonly (readonly string[])[];
}

function fakeSsh(answer: FakeAnswer): FakeSsh {
  const directory = scratchDirectories.createDirectory('puni-dashboard-');
  const path = join(directory, 'ssh');
  const log = join(directory, 'ssh.log');
  const pid = join(directory, 'ssh.pid');
  writeFileSync(path, fakeSshText(log, pid, answer));
  chmodSync(path, 0o755);
  return {
    path,
    pid,
    calls: () =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line) as string[])
        : [],
  };
}

/** This machine's process runner and files, with ssh being `fake`: the real one is never run. */
function hostWith(fake: FakeSsh): { processRunner: PuniProcessRunner; fileSystem: PuniFileSystem } {
  const container = DiBag.createBuilder().withInstalledModules([nodeHostModule]).buildContainer();
  const runner = container.resolve('processRunner');
  const swapped = (argv: readonly string[]): readonly string[] =>
    argv[0] === 'ssh' ? [fake.path, ...argv.slice(1)] : argv;
  return {
    processRunner: {
      run: (argv, options) => runner.run(swapped(argv), options),
      runAttached: (argv, options) => runner.runAttached(swapped(argv), options),
      runAwaited: (argv, options) => runner.runAwaited(swapped(argv), options),
    },
    fileSystem: container.resolve('fileSystem'),
  };
}

const argoCdSettings = (): string =>
  readFileSync(join(repositoryRoot, 'infra/ansible/roles/argocd/vars/main.yml'), 'utf8');

/**
 * The dashboards on this machine through `fake`, the records' k3s server being `node` and the
 * argocd role's constants this repository's unless `settings` is given; `'absent'` has none.
 */
async function dashboards(
  fake: FakeSsh,
  settings: string = argoCdSettings(),
): Promise<PuniDashboards> {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createDashboards } = await import('./dashboard.feature');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createDashboardReach } = await import('./dashboard-reach.resource');
  return createDashboards({
    checkoutRegistry: {
      locate: () => ({ root: cwd, type: 'system-state' }),
      resolve: () => ({ root: '/w/puni-records', type: 'system-records' }),
    } as never,
    checkoutFiles: {
      open: () => ({
        describe: () => (settings === 'absent' ? 'absent' : 'file'),
        readText: () => settings,
      }),
    } as never,
    nodeInventory: {
      findByRole: () => node,
      findTestVm: (_: string, name: string) => ({ name, ssh: name, roles: [], test: true }),
    } as never,
    testVms: { directory: () => '/w/vms' } as never,
    dashboardReach: createDashboardReach(hostWith(fake)),
  });
}

/** A port nothing listens on now. */
function freePort(): number {
  const probe = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { drain: () => undefined } });
  const { port } = probe;
  probe.stop(true);
  return port;
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const clusterAddress = { stdout: '192.0.2.9', stderr: '', code: 0 };

test('[p20] a dashboard is forwarded on loopback alone, and the forward ends with the command', async () => {
  const ssh = fakeSsh(clusterAddress);
  const open = await dashboards(ssh);

  // A port in use is refused by its number, and nothing is started.
  const taken = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { drain: () => undefined } });
  try {
    const input: PuniOpsDashboardInput = { dashboard: 'argocd', port: taken.port };
    expect(open.openDashboard(cwd, input)).toEqual({
      kind: 'refused',
      reason: `port ${String(taken.port)} on this machine is in use, so the forward cannot listen there; give another with --port`,
    });
    expect(ssh.calls()).toEqual([]);
  } finally {
    taken.stop(true);
  }

  // The forward listens on 127.0.0.1 alone, and its ssh is gone once the command returns.
  const port = freePort();
  const outcome = open.openDashboard(cwd, { dashboard: 'argocd', port });
  expect(outcome).toEqual({
    kind: 'forwarded',
    dashboard: 'argocd',
    node: 'alpha',
    address: `https://127.0.0.1:${String(port)}`,
    exitCode: 0,
  });
  const [read, forward] = ssh.calls();
  expect(read?.slice(0, 5)).toEqual(['alpha-alias', '--', "'sudo'", "'-n'", "'k3s'"]);
  const at = forward?.indexOf('-L') ?? -1;
  expect(forward?.[at + 1]).toBe(`127.0.0.1:${String(port)}:192.0.2.9:443`);
  expect(forward).toContain('ExitOnForwardFailure=yes');
  expect(forward).toContain('-tt');
  expect(isRunning(Number(readFileSync(ssh.pid, 'utf8')))).toBe(false);
  const after = Bun.listen({ hostname: '127.0.0.1', port, socket: { drain: () => undefined } });
  after.stop(true);
});

test('[p20] the session on the node ends with 0 on a hang-up, after saying where and how to log in', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { argoCdPlaceOf, loginScript } = await import('./dashboards');
  const read = argoCdPlaceOf(argoCdSettings());
  if (!('place' in read)) throw new Error(read.problem);
  const directory = scratchDirectories.createDirectory('puni-dashboard-node-');
  writeFileSync(
    join(directory, 'k3s'),
    `#!/bin/sh\necho "$*" >> "${directory}/k3s.log"\nprintf %s czNjcmV0\n`,
  );
  chmodSync(join(directory, 'k3s'), 0o755);
  writeFileSync(join(directory, 'sudo'), '#!/bin/sh\n[ "$1" = -n ] && shift\nexec "$@"\n');
  chmodSync(join(directory, 'sudo'), 0o755);
  const session = Bun.spawn(['sh', '-c', loginScript(read.place, 8443)], {
    env: { ...process.env, PATH: `${directory}:${process.env['PATH'] ?? ''}` },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const reader = session.stdout.getReader();
  let said = '';
  while (!said.includes('Ctrl-C ends the forward.')) {
    const { value, done } = await reader.read();
    if (done) break;
    said += new TextDecoder().decode(value);
  }
  session.kill('SIGHUP');
  expect(await session.exited).toBe(0);
  expect(said).toBe(
    [
      'Argo CD answers at https://127.0.0.1:8443; its certificate is its own, so the browser asks once.',
      'Log in as viewer with the password s3cret',
      'Ctrl-C ends the forward.',
      '',
    ].join('\n'),
  );
  expect(readFileSync(join(directory, 'k3s.log'), 'utf8')).toBe(
    'kubectl --namespace argocd get secret puni-argocd-viewer -o jsonpath={.data.password}\n',
  );
});

test('[p20] the Argo Workflows dashboard is said by name to be missing where it is not installed', async () => {
  const ssh = fakeSsh({
    stdout: '',
    stderr: 'Error from server (NotFound): services "argo-server" not found\n',
    code: 1,
  });
  const open = await dashboards(ssh);
  expect(open.openDashboard(cwd, { dashboard: 'workflows', port: freePort() })).toEqual({
    kind: 'refused',
    reason:
      'Argo Workflows is not installed on alpha: the namespace argo-workflows has no service argo-server',
  });
  expect(ssh.calls()).toEqual([
    [
      'alpha-alias',
      '--',
      "'sudo'",
      "'-n'",
      "'k3s'",
      "'kubectl'",
      "'--namespace'",
      "'argo-workflows'",
      "'get'",
      "'service'",
      "'argo-server'",
      "'-o'",
      "'jsonpath={.spec.clusterIP}'",
    ],
  ]);
});

test('[p20] the Argo Workflows dashboard forwards its server and makes a read-only token of eight hours', async () => {
  const ssh = fakeSsh({ stdout: '192.0.2.12', stderr: '', code: 0 });
  const open = await dashboards(ssh);
  const port = freePort();
  const outcome = open.openDashboard(cwd, { dashboard: 'workflows', port, testVm: 't1plat1' });
  expect(outcome).toMatchObject({ kind: 'forwarded', node: 't1plat1', exitCode: 0 });
  const forward = ssh.calls()[1] ?? [];
  expect(forward[forward.indexOf('-L') + 1]).toBe(`127.0.0.1:${String(port)}:192.0.2.12:2746`);
  expect(forward.slice(forward.indexOf('-L') + 2, forward.indexOf('-L') + 5)).toEqual([
    '-F',
    '/w/vms/ssh_config',
    't1plat1',
  ]);
  expect(ssh.calls()[0]?.slice(0, 3)).toEqual(['-F', '/w/vms/ssh_config', 't1plat1']);
  expect(forward.at(-1)).toContain(
    "token=$(sudo -n k3s kubectl --namespace '\\''argo-workflows'\\'' create token '\\''dashboard-viewer'\\'' --duration 8h)",
  );
});

test('[p20] a service with no cluster address, and kubectl failing otherwise, are defects that say what came back', async () => {
  const headless = await dashboards(fakeSsh({ stdout: 'None', stderr: '', code: 0 }));
  expect(headless.openDashboard(cwd, { dashboard: 'argocd', port: freePort() })).toEqual({
    kind: 'defective',
    reason: 'the service argocd-server in argocd on alpha has no cluster address but "None"',
  });
  const refused = await dashboards(
    fakeSsh({ stdout: '', stderr: 'The connection to the server was refused\n', code: 1 }),
  );
  expect(refused.openDashboard(cwd, { dashboard: 'argocd', port: freePort() })).toEqual({
    kind: 'defective',
    reason:
      'kubectl on alpha exited 1 reading the service argocd-server: The connection to the server was refused',
  });
  // A kubectl with no kubeconfig asks another server, whose NotFound names no service.
  const elsewhere =
    'Error from server (NotFound): the server could not find the requested resource';
  const astray = await dashboards(fakeSsh({ stdout: '', stderr: `${elsewhere}\n`, code: 1 }));
  expect(astray.openDashboard(cwd, { dashboard: 'argocd', port: freePort() })).toEqual({
    kind: 'defective',
    reason: `kubectl on alpha exited 1 reading the service argocd-server: ${elsewhere}`,
  });
});

test('[p20] Argo CD is found by the argocd role constants, and their absence is named', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { argoCdPlaceOf } = await import('./dashboards');
  expect(argoCdPlaceOf(argoCdSettings())).toMatchObject({
    place: {
      namespace: 'argocd',
      service: 'argocd-server',
      login: { kind: 'password', account: 'viewer', keptIn: 'puni-argocd-viewer' },
    },
  });
  expect(argoCdPlaceOf('argocd_namespace: argocd\n')).toEqual({
    problem: 'names no argocd_viewer with an account and kept_in',
  });
  const open = await dashboards(fakeSsh(clusterAddress), 'absent');
  expect(open.openDashboard(cwd, { dashboard: 'argocd', port: freePort() })).toMatchObject({
    kind: 'defective',
    reason:
      "infra/ansible/roles/argocd/vars/main.yml is missing, and puni dash ops dashboard argocd reads Argo CD's namespace and viewer there",
  });
});

test('[p20] a port is in use when the kernel lists a listening socket on it at any address', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { isPortListened } = await import('./dashboards');
  const header = '  sl  local_address rem_address   st tx_queue rx_queue';
  const ipv4 = `${header}\n   0: 0100007F:20FB 00000000:0000 0A 00000000:00000000\n   1: 0100007F:0AB2 0100007F:20FB 01 00000000:00000000\n`;
  const ipv6 = `${header}\n   0: 00000000000000000000000000000000:0AB2 00000000000000000000000000000000:0000 0A 00000000:00000000\n`;
  expect(isPortListened([ipv4], 8443)).toBe(true);
  expect(isPortListened([ipv4], 2738)).toBe(false);
  expect(isPortListened([ipv4, ipv6], 2738)).toBe(true);
});
