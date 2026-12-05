import { describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { explainDefect } from '@puni-monorepo/shared-checkout';
import { memoryHost } from '@puni-monorepo/shared-testing';
import { controllerArguments, createConvergeController } from './converge-controller.resource';
import { opsDefects } from './failures';
import { createNodeInventory } from './node-inventory.resource';
import { testInventoryText } from './nodes';
import { hostnameOf, inventoryText, readPlayReport, withoutTemporaryPaths } from './play-report';
import { sshConfigText } from './test-vms.resource';

/** Ansible's JSON report of one play on `t1bast1`, with these task results. */
function ansibleJson(tasks: readonly [string, Record<string, unknown>][]): string {
  return JSON.stringify({
    plays: [
      { tasks: tasks.map(([name, outcome]) => ({ task: { name }, hosts: { t1bast1: outcome } })) },
    ],
    stats: {},
  });
}

const exited = (stdout: string, exitCode = 0, stderr = '') => ({ stdout, stderr, exitCode });

describe("a play's report", () => {
  test('names the tasks that changed; only the changed items of a loop count in the digest', () => {
    const reportOf = (unchanged: string, changed: string) =>
      readPlayReport(
        't1bast1',
        exited(
          ansibleJson([
            ['Gathering Facts', { changed: false }],
            ['base : Write the firewall', { changed: true, diff: { before: 'a', after: 'b' } }],
            [
              'base : Make the directories',
              {
                changed: true,
                results: [
                  { changed: false, diff: { path: unchanged } },
                  { changed: true, diff: { path: changed } },
                ],
              },
            ],
          ]),
        ),
      );
    const report = reportOf('/etc/puni', '/etc/x');
    expect(report.changed).toEqual(['base : Write the firewall', 'base : Make the directories']);
    expect(report.digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(report.failed).toBeUndefined();
    expect(reportOf('/etc/other', '/etc/x').digest).toBe(report.digest);
    expect(reportOf('/etc/puni', '/etc/y').digest).not.toBe(report.digest);
  });

  test('its digest is the same whatever temporary paths Ansible used, and changes with the diff', () => {
    const digestOf = (after: string) =>
      readPlayReport(
        't1bast1',
        exited(ansibleJson([['copy', { changed: true, diff: { after_header: after } }]])),
      ).digest;
    const first = digestOf('/home/controller/.ansible/tmp/ansible-local-12ab/tmpq1w2/source');
    expect(digestOf('/home/controller/.ansible/tmp/ansible-local-98zy/tmpz9x8/source')).toBe(first);
    expect(digestOf('/root/.ansible/tmp/ansible-tmp-1764936000.1-77-1/source')).toBe(first);
    expect(digestOf('/etc/collector.yaml')).not.toBe(first);
  });

  test.each([
    ['/home/c/.ansible/tmp/ansible-local-1a/tmpb/x end', '<tmp> end'],
    ['"/tmp/tmpab_12" and /tmp/ansible-tmp-1.2-3/y', '"<tmp>" and <tmp>'],
    ['/etc/puni/node.json', '/etc/puni/node.json'],
  ])('removing temporary paths from %s gives %s', (text, expected) => {
    expect(withoutTemporaryPaths(text)).toBe(expected);
  });

  test('a failed task is named, with its message', () => {
    expect(
      readPlayReport(
        't1bast1',
        exited(
          ansibleJson([
            ['base : Install', { changed: false, failed: true, msg: 'no such package' }],
          ]),
          2,
        ),
      ).failed,
    ).toBe('the task "base : Install" failed: no such package');
  });

  test('a run that printed no report names the error it printed', () => {
    expect(
      readPlayReport(
        't1bast1',
        exited('', 4, 'warning: x\nERROR! the playbook could not be read\n'),
      ).failed,
    ).toBe('ansible-playbook exited 4 with no report: ERROR! the playbook could not be read');
  });

  test('a run that exited badly with no failed task says so', () => {
    expect(
      readPlayReport('t1bast1', exited(ansibleJson([]), 1, 'fatal: [t1bast1]: UNREACHABLE!'))
        .failed,
    ).toBe('ansible-playbook exited 1: fatal: [t1bast1]: UNREACHABLE!');
  });
});

describe('the controller', () => {
  test('writes an inventory of one node in its type group', () => {
    expect(inventoryText({ name: 't1bast1', type: 'bast', ssh: 't1bast1' })).toBe(
      '[bast]\nt1bast1 puni_node_type=bast ansible_host=t1bast1\n',
    );
  });

  test('reads the address an alias points at from ssh -G', () => {
    expect(hostnameOf('t1bast1', 'user ops\nhostname 127.0.0.1\nport 2201\n')).toBe('127.0.0.1');
    throws(() => hostnameOf('t1bast1', 'user ops\n'), {
      message: 'ssh -G t1bast1 printed no hostname',
    });
  });

  test('runs in a container named for the node, on the host network, with its files read-only', () => {
    const play = {
      ansible: '/repo/infra/ansible',
      node: { name: 't1bast1', type: 'bast', ssh: 't1bast1' },
      access: { config: '/cache/puni/test-vms/ssh_config' },
      vars: '/repo/vars.json',
    };
    expect(
      controllerArguments('puni-ansible-controller:abc', play, '/tmp/inv', '/home/u', { A: '1' }, [
        'ansible-playbook',
        'playbooks/bast.yml',
      ]),
    ).toEqual([
      ...['docker', 'run', '--rm', '--name', 'puni-converge-t1bast1'],
      ...['--network', 'host', '--workdir', '/work'],
      ...['--volume', '/repo/infra/ansible:/work:ro', '--volume', '/tmp/inv:/inventory:ro'],
      ...['--volume', '/cache/puni/test-vms:/cache/puni/test-vms:ro'],
      ...['--env', 'ANSIBLE_SSH_ARGS=-F /cache/puni/test-vms/ssh_config'],
      ...['--volume', '/repo/vars.json:/repo/vars.json:ro'],
      ...['--env', 'ANSIBLE_CONFIG=/work/ansible.cfg', '--env', 'A=1'],
      ...['puni-ansible-controller:abc', 'ansible-playbook', 'playbooks/bast.yml'],
      ...['--extra-vars', '@/repo/vars.json'],
    ]);
    expect(
      controllerArguments(
        'i',
        { ...play, access: {}, vars: undefined },
        '/tmp/inv',
        '/home/u',
        {},
        [],
      ),
    ).toContain('/home/u/.ssh:/home/controller/.ssh:ro');
  });

  test.each([
    [undefined, 'converge sends its spans to a collector, and this host names none'],
    [{ endpoint: 'ftp://x' }, "the host's telemetry.json cannot be used: its endpoint ftp://x"],
  ])('refuses telemetry %j, naming telemetry.json', async (file, said) => {
    const host = memoryHost({});
    const controller = createConvergeController({
      ...{ processRunner: host.services.processRunner(), fileSystem: host.services.fileSystem() },
      hostConfiguration: { read: () => Promise.resolve(file) },
      ambientEnvironment: { variables: () => ({}) },
      clock: host.services.clock(),
    });
    let caught: unknown;
    await controller.collector().catch((error: unknown) => {
      caught = error;
    });
    expect(String(caught)).toContain(said);
    expect(String(caught)).toContain('telemetry.json');
  });

  test('reads the collector from telemetry.json', async () => {
    const host = memoryHost({});
    const controller = createConvergeController({
      ...{ processRunner: host.services.processRunner(), fileSystem: host.services.fileSystem() },
      hostConfiguration: { read: () => Promise.resolve({ endpoint: 'http://127.0.0.1:4318/' }) },
      ambientEnvironment: { variables: () => ({}) },
      clock: host.services.clock(),
    });
    expect(await controller.collector()).toBe('http://127.0.0.1:4318');
  });
});

describe("the test VMs' inventory", () => {
  const directory = '/cache/puni/test-vms';
  const find = (text: string | undefined, name: string) => {
    const host = memoryHost(text === undefined ? {} : { [`${directory}/nodes.json`]: text });
    return createNodeInventory({ fileSystem: host.services.fileSystem() }).findTestVm(
      directory,
      name,
    );
  };

  test('names every VM that is up as a test machine of the type its name says', () => {
    const text = testInventoryText(['t1bast1', 't1plat1']);
    expect(JSON.parse(text)).toEqual({
      nodes: [
        { name: 't1bast1', ssh: 't1bast1', roles: [], type: 'bast', test: true },
        { name: 't1plat1', ssh: 't1plat1', roles: [], type: 'plat', test: true },
      ],
    });
    expect(find(text, 't1plat1')).toEqual({
      name: 't1plat1',
      ssh: 't1plat1',
      roles: [],
      type: 'plat',
      test: true,
    });
  });

  test.each([
    [
      { name: 't1bast1', ssh: 't1bast1', roles: [], type: 'bast' },
      'nodes[0] is not a test machine; every test VM says test: true',
    ],
    [
      { name: 't1bast1', ssh: 'prod-bastion', roles: [], type: 'bast', test: true },
      "nodes[0].ssh is prod-bastion; a test VM's SSH alias is its name, t1bast1",
    ],
  ])('refuses %j', (node, problem) => {
    let caught: unknown;
    try {
      find(JSON.stringify({ nodes: [node] }), 't1bast1');
    } catch (error) {
      caught = error;
    }
    expect(explainDefect(caught, opsDefects)).toBe(
      `${directory}/nodes.json ${problem}; fix: correct ${directory}/nodes.json as the message says`,
    );
  });

  test('is missing until a VM is started, which the error says how to do', () => {
    let caught: unknown;
    try {
      find(undefined, 't1bast1');
    } catch (error) {
      caught = error;
    }
    expect(explainDefect(caught, opsDefects)).toBe(
      `${directory}/nodes.json is missing, so no test VM is up; fix: start one with puni dash ops vm up NAME PORT`,
    );
  });

  test("an SSH configuration names each VM at its port on 127.0.0.1, with the VMs' own key", () => {
    expect(sshConfigText(directory, new Map([['t1bast1', '2201']]))).toBe(
      `Host t1bast1\n  HostName 127.0.0.1\n  Port 2201\n  User ops\n  IdentityFile ${directory}/id_ed25519\n  IdentitiesOnly yes\n  UserKnownHostsFile ${directory}/known_hosts\n  StrictHostKeyChecking accept-new\n`,
    );
  });
});
