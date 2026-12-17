import assert from 'node:assert/strict';
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { explainDefect } from '@puni-monorepo/shared-checkout';
import { createMemoryHost, runTestCliCommand, testEnv } from '@puni-monorepo/shared-testing';
import type {
  PuniAppliedMachine,
  PuniConvergeApproval,
  PuniConvergePlayOptions,
} from '@puni-monorepo/shared-converge';
import { opsCommandBindings } from './group';
import { createOpsServices } from './ops-services.feature';
import { unusedTestServicesCommands } from './services-docker.test-host';
import {
  changeIdOf,
  confirmRun,
  keptOrWhy,
  controllerArguments,
  pinnedKnownHostsText,
  playSshArguments,
  playSshConfigText,
  unconfirmedReason,
} from './controller-run';
import { createConvergeController } from './converge-controller.resource';
import { opsDefects } from './failures';
import { unusedHostMemory } from './host-memory.test-host';
import { createNodeInventory } from './node-inventory.resource';
import type { PuniOpsNode } from './contract';
import { everyTestPasses, infraTestStampPath } from './infra-tests';
import { puniCacheDirectory, testInventoryText } from './nodes';
import { setUpReach } from './play-reach.resource';
import { readVars, refusedRoleConstant, roleConstantNames, scanPlaybooks } from './play-guards';
import { inventoryText, readPlayReport } from './play-report';
import { isLoopbackAddress, readKnownHost, readKnownHostLines, readSshTarget } from './ssh-target';
import { createTestVms, sshConfigText, userDataText } from './test-vms.resource';

const inputs = { commit: 'c1', varsSha256: 'v1' };

/** Ansible's JSON report of one play on `t1bast1`: these task rows, and its recap. */
function ansibleJson(
  tasks: readonly [string, Record<string, unknown>][],
  recap: Record<string, unknown> | null = {
    changed: tasks.filter(([, row]) => row['changed'] === true).length,
  },
): string {
  return JSON.stringify({
    plays: [{ tasks: tasks.map(([name, row]) => ({ task: { name }, hosts: { t1bast1: row } })) }],
    stats: recap === null ? {} : { t1bast1: recap },
  });
}

/** The report of a run that printed `stdout` and exited `exitCode`. */
const reportOf = (stdout: string, exitCode = 0, digestInputs = inputs) =>
  readPlayReport('t1bast1', { stdout, exitCode }, digestInputs);

/** The digest of one changed copy task with these module arguments and diff. */
const digestOf = (
  args: Record<string, unknown>,
  diff: Record<string, unknown>,
  digestInputs = inputs,
) =>
  reportOf(
    ansibleJson([['copy', { changed: true, invocation: { module_args: args }, diff }]]),
    0,
    digestInputs,
  ).digest;

describe("[p20] a play's report", () => {
  test('names the tasks that changed; only the changed items of a loop count', () => {
    const loop = (unchanged: string, changed: string) =>
      reportOf(
        ansibleJson([
          ['Gathering Facts', { changed: false }],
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
      );
    const report = loop('/etc/puni', '/etc/x');
    expect(report.changed).toEqual(['base : Make the directories']);
    expect(report.recapChanged).toBe(1);
    expect(report.digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(report.failed).toBeUndefined();
    expect(loop('/etc/other', '/etc/x').digest).toBe(report.digest);
    expect(loop('/etc/puni', '/etc/y').digest).not.toBe(report.digest);
  });

  test('its digest ignores the temporary paths Ansible writes in known fields only', () => {
    const first = digestOf(
      { src: '/home/controller/.ansible/tmp/ansible-tmp-1.2-3/source', dest: '/etc/a' },
      { after_header: '/home/controller/.ansible/tmp/ansible-local-12ab/tmpq1w2x3e4/source' },
    );
    expect(
      digestOf(
        { src: '/home/controller/.ansible/tmp/ansible-tmp-9.8-7/source', dest: '/etc/a' },
        { after_header: '/home/controller/.ansible/tmp/ansible-local-98zy/tmpz9x8c7v6/source' },
      ),
    ).toBe(first);
    expect(digestOf({ dest: '/etc/a' }, { after: 'path /tmp/tmp-a' })).not.toBe(
      digestOf({ dest: '/etc/a' }, { after: 'path /tmp/tmp-b' }),
    );
    expect(digestOf({ dest: '/etc/a' }, { after: 'ansible-tmp-1 here' })).not.toBe(
      digestOf({ dest: '/etc/a' }, { after: 'ansible-tmp-2 here' }),
    );
  });

  test("its digest changes with a task's resolved arguments, the commit, and the vars", () => {
    const one = digestOf({ cmd: 'systemctl restart a' }, {});
    expect(digestOf({ cmd: 'systemctl restart b' }, {})).not.toBe(one);
    expect(digestOf({ cmd: 'systemctl restart a' }, {}, { ...inputs, commit: 'c2' })).not.toBe(one);
    expect(digestOf({ cmd: 'systemctl restart a' }, {}, { ...inputs, varsSha256: 'v2' })).not.toBe(
      one,
    );
  });

  test("its digest holds what a preview's ping stand-in says the apply would do", () => {
    const standIn = (said: string) =>
      reportOf(
        ansibleJson([['base : Show the packages the node lacks', { changed: true, ping: said }]]),
      ).digest;
    expect(standIn('install vim')).toMatch(/^[0-9a-f]{64}$/u);
    expect(standIn('install vim')).not.toBe(standIn('install lnav'));
  });

  test("its digest changes with a loop's items, so two previews listing different service changes differ", () => {
    const listing = (...items: string[]) =>
      reportOf(
        ansibleJson([
          [
            'guard : Say what the change would set, under a revert',
            { changed: true, results: items.map((said) => ({ changed: true, ['item']: said })) },
          ],
        ]),
      ).digest;
    expect(listing('nftables.service starts')).not.toBe(listing('wg-quick@wg0.service stops'));
    expect(listing('nftables.service starts')).toBe(listing('nftables.service starts'));
  });

  test('a no_log task counts by its censored result', () => {
    expect(
      reportOf(ansibleJson([['key', { changed: true, censored: 'hidden', results: [] }]])).digest,
    ).toMatch(/^[0-9a-f]{64}$/u);
  });

  test.each<[string, string, number, string]>([
    [
      'a failed task, named without what it printed',
      ansibleJson([['base : Install', { changed: false, failed: true, msg: 'the secret is x' }]]),
      2,
      'the task "base : Install" failed',
    ],
    [
      'a node it could not reach',
      ansibleJson([['Gathering Facts', { unreachable: true, msg: 'no route' }]]),
      4,
      'the node could not be reached at the task "Gathering Facts"',
    ],
    [
      'no report',
      'ERROR! the vault password is x',
      4,
      'ansible-playbook exited 4 without a report',
    ],
    [
      'no recap for the node',
      ansibleJson([['copy', { changed: true }]], null),
      0,
      'the report has no recap for t1bast1',
    ],
    [
      'no task run on the node',
      ansibleJson([], { changed: 0 }),
      0,
      'the report shows no task run on t1bast1',
    ],
    [
      'a recap that disagrees with the task rows',
      ansibleJson([['copy', { changed: true }]], { changed: 2 }),
      0,
      'the recap counts 2 changed tasks on t1bast1, but the task rows show 1',
    ],
    [
      'an exit other than 0 with nothing else wrong',
      ansibleJson([['copy', { changed: false }]], { changed: 0 }),
      1,
      'ansible-playbook exited 1',
    ],
  ])('fails on %s', (_, stdout, exitCode, reason) => {
    const report = reportOf(stdout, exitCode);
    expect(report.failed).toBe(reason);
    expect(report.digest).toBe('');
  });
});

describe("[p20] the controller's inventory and container", () => {
  test('writes the inventory as JSON, every value a string or boolean Ansible reads as it is', () => {
    const text = inventoryText({ name: 't1bast1', type: 'bast', host: '127.0.0.1', test: true });
    expect(JSON.parse(text)).toEqual({
      all: {
        children: {
          bast: {
            hosts: {
              t1bast1: {
                puni_node_type: 'bast',
                puni_test_machine: true,
                ansible_host: '127.0.0.1',
              },
            },
          },
        },
      },
    });
    const real = inventoryText({ name: 'm2bast1', type: 'bast', host: 'm2', test: false });
    expect(real).toContain('"puni_test_machine":false');
  });

  test('runs in a container named for the node, on the host network, with its files read-only', () => {
    expect(
      controllerArguments({
        image: 'puni-ansible-controller:abc',
        node: 't1bast1',
        ansible: '/tmp/t/infra/ansible',
        files: '/tmp/t/puni',
        mounts: [['/cache/vms', '/cache/vms']],
        env: { A: '1' },
        command: ['ansible-playbook', 'playbooks/bast.yml'],
      }),
    ).toEqual([
      ...['docker', 'run', '--rm', '--name', 'puni-converge-t1bast1'],
      ...['--network', 'host', '--workdir', '/work'],
      ...['--volume', '/tmp/t/infra/ansible:/work:ro', '--volume', '/tmp/t/puni:/puni:ro'],
      ...['--volume', '/cache/vms:/cache/vms:ro'],
      ...['--env', 'ANSIBLE_CONFIG=/work/ansible.cfg', '--env', 'A=1'],
      ...['puni-ansible-controller:abc', 'ansible-playbook', 'playbooks/bast.yml'],
    ]);
  });

  const pinned: PuniAppliedMachine = {
    ...{ address: '192.0.2.4', port: 22, user: 'ops', hostKey: 'h' },
    knownHosts: ['@cert-authority ssh-ed25519 AAAAca', 'ssh-ed25519 AAAAnode'],
  };

  test('trusts only the pinned keys, under one alias SSH checks them by', () => {
    expect(pinnedKnownHostsText(pinned)).toBe(
      '@cert-authority puni-pinned ssh-ed25519 AAAAca\npuni-pinned ssh-ed25519 AAAAnode\n',
    );
  });

  const route = [
    ...['  HostName 127.0.0.1', '  Port 2204', '  User ops', '  ProxyJump none'],
    ...['  ProxyCommand none', '  HostKeyAlias puni-pinned'],
    ...['  UserKnownHostsFile /puni/known_hosts', '  GlobalKnownHostsFile /dev/null'],
    ...['  StrictHostKeyChecking yes', '  UpdateHostKeys no', '  CheckHostIP no'],
  ];

  test("reaches a test VM straight at its pinned address with the VMs' key, reading no other configuration; its login alias the same way, offering no key itself", () => {
    expect(
      playSshConfigText({
        alias: 't1bast1',
        machine: { ...pinned, address: '127.0.0.1', port: 2204 },
        reach: { testVms: '/cache/vms' },
      }),
    ).toBe(
      [
        ...['Host *', '  ForwardAgent no', '  ControlMaster no', '  ControlPath none'],
        ...['  ControlPersist no', '  IdentityAgent none'],
        ...['Host t1bast1.puni-login', ...route, '  IdentitiesOnly yes'],
        ...['Host t1bast1', ...route],
        ...['  IdentityFile /cache/vms/id_ed25519', '  IdentitiesOnly yes', ''],
      ].join('\n'),
    );
  });

  test("reaches a real node through its pinned jump host, with the user's configuration last, and an agentproxy node through the agent alone", () => {
    const real = (agent: boolean) =>
      playSshConfigText({
        alias: 'm1plat1',
        machine: { ...pinned, jump: 'm2bast1' },
        reach: { agent },
      });
    expect(real(false)).toContain(
      '  IdentityAgent none\nHost m1plat1.puni-login\n  HostName 192.0.2.4\n',
    );
    expect(real(false)).toContain('  IdentitiesOnly yes\nHost m1plat1\n  HostName 192.0.2.4\n');
    expect(real(false)).toContain('  ProxyJump m2bast1\n  HostKeyAlias puni-pinned\n');
    expect(real(false)).not.toContain('ProxyCommand');
    expect(real(false).endsWith('Host *\n  Include /home/controller/.ssh/config\n')).toBe(true);
    expect(real(true)).toContain(
      '  IdentityAgent /run/puni/ssh-agent.sock\nHost m1plat1.puni-login\n',
    );
    expect(real(true).startsWith('Host *\n  ForwardAgent no\n  ControlMaster no\n')).toBe(true);
  });

  // No private key reaches the controller for an agentproxy node, so an IdentityFile the owner's
  // alias names is not there; with the alias's IdentitiesOnly yes, ssh would then offer no key at
  // all, the agent's included.
  test("offers the agent's keys to an agentproxy node whatever key file the owner's alias names", () => {
    const text = playSshConfigText({
      alias: 'm4agentproxy1',
      machine: { ...pinned, jump: 'm2bast1' },
      reach: { agent: true },
    });
    expect(text).toContain('  ProxyJump m2bast1\n  HostKeyAlias puni-pinned\n');
    const alias = text.slice(text.indexOf('Host m4agentproxy1\n'));
    expect(alias.indexOf('  IdentitiesOnly no\n')).toBeGreaterThan(0);
    expect(alias.indexOf('  IdentitiesOnly no\n')).toBeLessThan(alias.indexOf('  Include '));
    expect(
      playSshConfigText({
        alias: 'm1plat1',
        machine: { ...pinned, jump: 'm2bast1' },
        reach: { agent: false },
      }),
    ).not.toContain('IdentitiesOnly no');
  });

  // The jump host's alias in the owner's config names its key with IdentitiesOnly too; ssh offers
  // the agent's key for it only when that key's .pub is there.
  test("mounts the owner's config, known_hosts and public keys, and no private key, for an agentproxy node", () => {
    const fileSystem = createMemoryHost({}).services.fileSystem();
    for (const name of ['config', 'known_hosts', 'jump_ed25519', 'jump_ed25519.pub']) {
      fileSystem.write(`/h/.ssh/${name}`, 'x');
    }
    const { mounts } = setUpReach(
      {
        ...{ fileSystem, home: () => '/h', testVmsDirectory: () => '/cache/vms' },
        processRunner: {
          run: () => ({ kind: 'exited', exitCode: 0, stdout: '', stderr: '' }),
        } as never,
        ambientEnvironment: { variables: () => ({ SSH_AUTH_SOCK: '/run/agent.sock' }) },
        refuse: (reason: string) => assert.fail(reason),
      },
      {
        read: {
          ...{ name: 'm4agentproxy1', type: 'agentproxy', isTestMachine: false },
          ...{ puniManaged: true, ssh: 'm4agentproxy1', address: '192.0.2.4' },
        },
        machine: pinned,
        ...{ files: '/f', actor: 'person', applying: true },
      },
    );
    expect(mounts.map(([from]) => from).sort()).toEqual([
      '/h/.ssh/config',
      '/h/.ssh/jump_ed25519.pub',
      '/h/.ssh/known_hosts',
      '/run/agent.sock',
    ]);
  });

  // The bastion admits 20 new SSH connections from one address, then one a second: a play that
  // opened one per task would be cut off. Ansible adds its own ControlPath when ControlPersist is
  // set, and options on the command line outrank the configuration's ControlMaster no.
  test('shares one SSH connection per play, unless it uses the owner agent alone', () => {
    expect(playSshArguments(true)).toBe(
      '-F /puni/ssh_config -C -o ControlMaster=auto -o ControlPersist=60s',
    );
    expect(playSshArguments(true)).not.toContain('ControlPath');
    expect(playSshArguments(false)).toContain('-o ControlMaster=no -o ControlPath=none');
  });
});

describe('[p20] where an alias connects', () => {
  const settings = (extra: string) => `user ops\nhostname 127.0.0.1\nport 2204\n${extra}`;

  test('a loopback address is the target, with its port and user', () => {
    expect(readSshTarget('t1bast1', settings('proxycommand none\n'))).toEqual({
      target: { address: '127.0.0.1', port: 2204, user: 'ops' },
    });
  });

  test.each([
    ['proxyjump gate\n', 'the SSH alias t1bast1 goes through the jump host gate'],
    ['proxycommand nc %h %p\n', 'the SSH alias t1bast1 connects through a proxy command'],
  ])('refuses %j', (extra, refused) => {
    expect(readSshTarget('t1bast1', settings(extra))).toEqual({ refused });
  });

  test('refuses an address that is not loopback, saying test VMs are on 127.0.0.1', () => {
    expect(readSshTarget('t1bast1', 'user ops\nhostname 203.0.113.7\nport 22\n')).toEqual({
      refused:
        'the SSH alias t1bast1 points at 203.0.113.7, which is not a loopback address, where every test VM is',
    });
  });

  test('a real node is pinned under its address, bracketed with any port but 22, in the known hosts ssh -G names', () => {
    const files = 'userknownhostsfile /h/.ssh/known_hosts /h/.ssh/known_hosts2\n';
    expect(
      readKnownHost(
        'm1plat1',
        `user ops\nhostname 192.0.2.4\nport 22\nproxyjump m2bast1\n${files}`,
      ),
    ).toEqual({
      target: { address: '192.0.2.4', port: 22, user: 'ops' },
      jump: 'm2bast1',
      host: '192.0.2.4',
      files: ['/h/.ssh/known_hosts', '/h/.ssh/known_hosts2'],
    });
    expect(
      readKnownHost('m1plat1', `user ops\nhostname 192.0.2.4\nport 2222\n${files}`),
    ).toMatchObject({ host: '[192.0.2.4]:2222' });
    expect(
      readKnownHost(
        'm1plat1',
        `user ops\nhostname 192.0.2.4\nport 2222\nhostkeyalias plat\n${files}`,
      ),
    ).toMatchObject({ host: 'plat' });
  });

  test.each([
    ['user ops\nhostname 192.0.2.4\n', 'ssh -G m1plat1 printed no hostname, port or user'],
    [
      'user ops\nhostname 192.0.2.4\nport 22\n',
      "ssh -G m1plat1 names no known hosts file of the user's",
    ],
    [
      'user ops\nhostname 192.0.2.4\nport 22\nproxycommand nc %h %p\n',
      'the SSH alias m1plat1 connects through a proxy command, which converge does not carry into its controller; use ProxyJump',
    ],
  ])('a real node whose ssh -G prints %j is refused', (sshG, refused) => {
    expect(readKnownHost('m1plat1', sshG)).toEqual({ refused });
  });

  test('a known host is its key, and a CA or a revoked key keeps its marker', () => {
    const found = [
      '# Host 192.0.2.4 found: line 3',
      '|1|aGFzaA==|c2FsdA== ssh-ed25519 AAAAnode',
      '@cert-authority *.example ssh-ed25519 AAAAca comment',
      '@revoked 192.0.2.4 ssh-rsa AAAAold',
      '',
    ].join('\n');
    expect(readKnownHostLines(found)).toEqual({
      entries: [
        'ssh-ed25519 AAAAnode',
        '@cert-authority ssh-ed25519 AAAAca',
        '@revoked ssh-rsa AAAAold',
      ],
    });
    expect(readKnownHostLines('@weird host ssh-ed25519 AAAA\n')).toEqual({
      refused: 'a known hosts line cannot be read: @weird host ssh-ed25519 AAAA',
    });
    expect(readKnownHostLines('192.0.2.4 ssh-ed25519\n')).toEqual({
      refused: 'a known hosts line cannot be read: 192.0.2.4 ssh-ed25519',
    });
  });

  test.each([
    ['127.0.0.1', true],
    ['127.255.1.2', true],
    ['::1', true],
    ['0:0:0:0:0:0:0:1', true],
    ['192.0.2.1', false],
    ['127.0.0.256', false],
    ['0127.0.0.1', false],
    ['localhost', false],
    ['fd00::1', false],
    ['', false],
  ])('%s is loopback: %p', (address, loopback) => {
    expect(isLoopbackAddress(address)).toBe(loopback);
  });
});

describe('[p20] what a playbook may not hold', () => {
  test.each([
    ['    ansible.builtin.raw: reboot', 'raw and script run commands Ansible cannot preview'],
    ['  - script: run.sh', 'raw and script run commands Ansible cannot preview'],
    ['  delegate_to: localhost', 'delegate_to runs a task on another host'],
    ['  local_action: command id', 'local_action runs a task on the controller'],
    ['  connection: local', 'connection: changes how the node is reached'],
    [
      "    x: \"{{ lookup('pipe', 'id') }}\"",
      'a pipe or lines lookup runs a command on the controller, even in a preview',
    ],
    [
      '  with_lines: cat /etc/passwd',
      'a pipe or lines lookup runs a command on the controller, even in a preview',
    ],
  ])('refuses %j, naming the file and line', (line, why) => {
    expect(scanPlaybooks([{ path: 'roles/x/tasks/main.yml', text: `---\n${line}\n` }])).toBe(
      `roles/x/tasks/main.yml:2: ${why}`,
    );
  });

  test.each([
    ['- name: x\n  check_mode: false\n', 3],
    ['- name: x\n  check_mode: no\n', 3],
    ['- name: x\n  check_mode: "false"\n', 3],
    ["- name: x\n  check_mode: 'yes'\n", 3],
    ['- {name: x, check_mode: false}\n', 2],
    ['- name: x\n  check_mode: "{{ later }}"\n', 3],
    ['- name: x\n  check_mode: !!bool "false"\n', 3],
    ['- block:\n    - name: x\n      check_mode:\n', 4],
  ])('refuses a check_mode that is not plainly true: %j', (body, line) => {
    expect(scanPlaybooks([{ path: 'a.yml', text: `---\n${body}` }])).toBe(
      `a.yml:${String(line)}: check_mode set to anything but true may run a task even in a preview`,
    );
  });

  test.each(['true', 'yes', 'True'])('passes check_mode: %s', (value) => {
    expect(
      scanPlaybooks([{ path: 'a.yml', text: `- name: x\n  check_mode: ${value}\n` }]),
    ).toBeUndefined();
  });

  test.each([
    [
      '- hosts: all\n  vars:\n    ansible_ssh_common_args: -o ProxyCommand=x\n',
      'ansible_ssh_common_args',
      3,
    ],
    ['- set_fact:\n    ansible_host: 192.0.2.9\n', 'ansible_host', 2],
    ['- {hosts: all, vars: {ansible_connection: local}}\n', 'ansible_connection', 1],
    ['- vars:\n    ansible_ssh_args: -F /dev/null\n', 'ansible_ssh_args', 2],
    ['- vars:\n    ansible_port: 2222\n', 'ansible_port', 2],
  ])('refuses a playbook that sets how the node is reached: %j', (text, key, line) => {
    expect(scanPlaybooks([{ path: 'a.yml', text }])).toBe(
      `a.yml:${String(line)}: ${key} changes how the node is reached, which puni sets itself`,
    );
  });

  test.each([
    ['- &t {name: x}\n- *t\n', 2],
    ['- vars: &v\n    a: 1\n  tasks:\n    - name: x\n      *k : false\n', 5],
  ])('refuses a YAML alias, which may hide a key or value: %j', (text, line) => {
    expect(scanPlaybooks([{ path: 'a.yml', text }])).toBe(
      `a.yml:${String(line)}: a YAML alias may hide a key or value the scan cannot see; write it out`,
    );
  });

  test('refuses a key that is not plain text', () => {
    expect(scanPlaybooks([{ path: 'a.yml', text: '- ? [check_mode]\n  : false\n' }])).toBe(
      'a.yml:1: a key that is not plain text cannot be scanned',
    );
  });

  test('refuses a playbook that is not YAML', () => {
    expect(scanPlaybooks([{ path: 'a.yml', text: 'a: [1\n' }])).toMatch(
      /^a\.yml: is not valid YAML: /u,
    );
  });

  test('passes a comment, and every playbook this repository holds', () => {
    expect(scanPlaybooks([{ path: 'a.yml', text: '# delegate_to: nowhere\n' }])).toBeUndefined();
    const root = join(import.meta.dir, '..', '..', '..', '..', '..', 'infra', 'ansible');
    const walk = (directory: string): string[] =>
      readdirSync(directory).flatMap((name) => {
        const path = join(directory, name);
        return statSync(path).isDirectory() ? walk(path) : [path];
      });
    const files = walk(root)
      .filter((path) => /\.(?:ya?ml|j2)$/u.test(path))
      .map((path) => ({ path: relative(root, path), text: readFileSync(path, 'utf8') }));
    expect(files.length).toBeGreaterThan(10);
    expect(scanPlaybooks(files)).toBeUndefined();
  });
});

describe('[p30] a vars file', () => {
  test('holding plain values is used as it is', () => {
    expect(readVars('/v.json', '{"bastion_jump_keys": ["ssh-ed25519 AAAA k"]}')).toEqual({
      vars: { bastion_jump_keys: ['ssh-ed25519 AAAA k'] },
    });
    expect(readVars('/v.json', '{"guard_timeout": 30}')).toEqual({ vars: { guard_timeout: 30 } });
  });

  test.each([
    ['{"ansible_host": "elsewhere"}', 'ansible_host is an Ansible setting, which puni sets itself'],
    [
      '{"x": {"ansible_ssh_common_args": "-o ProxyCommand=y"}}',
      'x.ansible_ssh_common_args is an Ansible setting, which puni sets itself',
    ],
    [
      '{"keys": ["{{ lookup(\'pipe\', \'id\') }}"]}',
      'keys[0] holds a template ({{ or {%), which would run on the controller',
    ],
    [
      '{"x": "{% if true %}y{% endif %}"}',
      'x holds a template ({{ or {%), which would run on the controller',
    ],
    ['{"guard_change_id": "x"}', 'guard_change_id is set by puni or by the play itself'],
    ['{"guard_next": ""}', 'guard_next is set by puni or by the play itself'],
    ['{"guard_paths": []}', 'guard_paths is set by puni or by the play itself'],
    ['{"bastion_guard_paths": []}', 'bastion_guard_paths is set by puni or by the play itself'],
    ['{"bastion_guard_tables": []}', 'bastion_guard_tables is set by puni or by the play itself'],
    [
      '{"agent_host_guard_dynamic_sets": ["inet puni_agent refused4"]}',
      'agent_host_guard_dynamic_sets is set by puni or by the play itself',
    ],
    [
      '{"agent_proxy_guard_tables": ["inet filter"]}',
      'agent_proxy_guard_tables is set by puni or by the play itself',
    ],
    [
      '{"agent_host_guard_units": []}',
      'agent_host_guard_units is set by puni or by the play itself',
    ],
    ['{"puni_node_type": "plat"}', 'puni_node_type is set by puni or by the play itself'],
    ['{"puni_only_roles": ["caddy"]}', 'puni_only_roles is set by puni or by the play itself'],
    ['{"__x": 1}', '__x is set by puni or by the play itself'],
    [
      '{"__platform_host_connection": ["192.0.2.1"]}',
      '__platform_host_connection is set by puni or by the play itself',
    ],
    [
      '{"platform_host_guard_held": []}',
      'platform_host_guard_held is set by puni or by the play itself',
    ],
  ])('%s is refused, naming the key', (text, why) => {
    expect(readVars('/v.json', text)).toEqual({
      refused: `the vars file /v.json may not be used: ${why}`,
    });
  });

  test("setting a role's constant is refused, and the SSH settings and removed files are constants", () => {
    const roles = join(import.meta.dir, '..', '..', '..', '..', '..', 'infra', 'ansible', 'roles');
    const constants = roleConstantNames(
      readdirSync(roles)
        .map((role) => `roles/${role}/vars/main.yml`)
        .filter(
          (path) => statSync(join(roles, '..', path), { throwIfNoEntry: false }) !== undefined,
        )
        .map((path) => ({ path, text: readFileSync(join(roles, '..', path), 'utf8') })),
    );
    for (const name of [
      'base_sshd_settings',
      'base_replaced_sshd_drop_ins',
      'bastion_jump_sshd_settings',
      'bastion_replaced_sshd_drop_ins',
      'bastion_jump_key_options',
    ]) {
      expect(constants.has(name)).toBe(true);
    }
    expect(constants.has('bastion_jump_keys')).toBe(false);
    expect(
      refusedRoleConstant('/v.json', { base_sshd_settings: { AllowUsers: 'root' } }, constants),
    ).toBe(
      "the vars file /v.json may not be used: base_sshd_settings is a role's constant, fixed in its vars/main.yml",
    );
    expect(refusedRoleConstant('/v.json', { bastion_jump_keys: [] }, constants)).toBeUndefined();
    assert.throws(() => roleConstantNames([{ path: 'roles/x/vars/main.yml', text: '- a\n' }]), {
      message: 'roles/x/vars/main.yml does not define its constants as a mapping',
    });
  });

  test('that is not a JSON object is refused', () => {
    expect(readVars('/v.yml', 'a: 1')).toEqual({ refused: 'the vars file /v.yml is not JSON' });
    expect(readVars('/v.json', '[]')).toEqual({
      refused: 'the vars file /v.json is not a JSON object',
    });
  });
});

describe('[p10] the apply service', () => {
  const machine: PuniAppliedMachine = {
    ...{ address: '192.0.2.4', port: 22, user: 'ops' },
    ...{ knownHosts: ['ssh-ed25519 AAAAnode'], hostKey: 'h' },
  };

  /**
   * A controller whose records inventory holds only `node`, reached at 192.0.2.4, whose records
   * are clean and pushed unless `git` says otherwise, and which keeps every command it runs in
   * `ran`. `play` runs one play as the task of the run `r1` and its approval, changed by `change`.
   */
  const controllerOf = (
    node: PuniOpsNode,
    git: {
      readonly status?: string;
      readonly ahead?: string | undefined;
      readonly behind?: string;
      readonly fetch?: string;
    } = {},
    stamped = true,
  ) => {
    const host = createMemoryHost({});
    const fileSystem = host.services.fileSystem();
    if (stamped) {
      fileSystem.write(
        infraTestStampPath(puniCacheDirectory({}, fileSystem.homeDirectory()), node.type ?? ''),
        JSON.stringify({
          type: node.type,
          scope: 'full',
          tree: 'tree1',
          commit: 'c1',
          at: 'now',
          passed: true,
          steps: everyTestPasses.map((step) => ({ step, verdict: 'passed' })),
        }),
      );
    }
    const sshG = 'user ops\nhostname 192.0.2.4\nport 22\nuserknownhostsfile /h/known_hosts\n';
    const ran: string[] = [];
    const exited = (stdout: string, exitCode = 0) =>
      ({ kind: 'exited', exitCode, stdout, stderr: '' }) as const;
    const run = (argv: readonly string[]) => {
      ran.push(argv.join(' '));
      if (argv[0] === 'ssh' && argv[1] === '-G') return exited(sshG);
      if (argv[3] === 'rev-parse') return exited('tree1\n');
      if (argv[3] === 'fetch') {
        return git.fetch === undefined
          ? exited('')
          : ({ kind: 'exited', exitCode: 1, stdout: '', stderr: git.fetch } as const);
      }
      if (argv[3] === 'status') return exited(git.status ?? '');
      if (argv[3] === 'rev-list' && argv[5] === 'HEAD..@{upstream}') {
        return exited(git.behind ?? '0');
      }
      if (argv[3] === 'rev-list') {
        return 'ahead' in git && git.ahead === undefined
          ? exited('', 128)
          : exited(git.ahead ?? '0');
      }
      return { kind: 'unstarted', reason: 'not here' } as const;
    };
    const processRunner = {
      run,
      runAwaited: (argv: readonly string[]) => Promise.resolve(run(argv)),
      runAttached: () => ({ kind: 'unstarted', reason: 'not here' }) as const,
    };
    const ambientEnvironment = { variables: () => ({ SSH_AUTH_SOCK: '/run/agent.sock' }) };
    const controller = createConvergeController({
      ids: host.services.ids(),
      processRunner,
      fileSystem,
      hostConfiguration: { read: () => Promise.resolve(undefined) },
      ambientEnvironment,
      clock: host.services.clock(),
      checkoutRegistry: {
        locate: () => ({ root: '/w/demo', type: 'system-state' }),
        resolve: () => ({ root: '/w/demo-records', type: 'system-records' }),
      } as never,
      checkoutFiles: { open: () => ({ describe: () => 'absent' }) } as never,
      nodeInventory: {
        ...{ find: () => node, findByRole: () => node, findTestVm: () => node },
        ...{ list: () => [node], listTestVms: () => [node] },
      },
      testVms: createTestVms({
        processRunner,
        fileSystem,
        ambientEnvironment,
        hostMemory: unusedHostMemory,
      }),
    });
    const approval: PuniConvergeApproval = {
      ...{ runId: 'r1', node: node.name, digest: 'd1', commit: 'c1', varsSha256: '' },
      ...{ machine, isTestMachine: false, given: false },
    };
    const play = async (
      change: {
        readonly mode?: string;
        readonly actor?: 'person' | 'agent';
        readonly task?: string | undefined;
        readonly approval?: Partial<PuniConvergeApproval> | undefined;
      } = {},
    ): Promise<string> => {
      const mode = (change.mode ?? 'apply') as PuniConvergePlayOptions['mode'];
      const task = 'task' in change ? change.task : mode;
      const env = testEnv('/w/demo', {
        actor: { kind: change.actor ?? 'person', id: 'owner' },
        ...(task === undefined
          ? {}
          : { run: { runId: 'r1', workflow: 'converge', startedAt: '', task } }),
      });
      const given =
        'approval' in change
          ? change.approval === undefined
            ? {}
            : { approval: { ...approval, ...change.approval } }
          : { approval };
      return controller
        .play(
          { node: node.name, inventory: 'records', cwd: '/w/demo' },
          { mode, commit: 'c1', telemetry: { endpoint: 'http://127.0.0.1:4318' }, ...given },
          env,
        )
        .then(
          () => 'played',
          (error: unknown) => String(error),
        );
    };
    return { ran, play };
  };
  const managed: PuniOpsNode = {
    name: 'm1bast1',
    ssh: 'alias',
    roles: [],
    type: 'bast',
    puniManagedFrom: '2026-12-01T00:00:00Z',
  };
  const reachedTree = 'is not a directory; converge and the test VMs run from';

  test('refuses a real node whose puniManagedFrom is still to come', async () => {
    const { ran, play } = controllerOf({ ...managed, puniManagedFrom: '2999-01-01T00:00:00Z' });
    expect(await play()).toContain('m1bast1 is a real node puni does not manage yet');
    expect(ran).toEqual(['ssh -G alias']);
  });

  test.each(['bast', 'plat', 'agent', 'agentproxy'] as const)(
    'refuses an unmanaged real %s node before it runs anything but ssh -G',
    async (type) => {
      const { ran, play } = controllerOf({ name: `m1${type}1`, ssh: 'alias', roles: [], type });
      expect(await play()).toContain(`m1${type}1 is a real node puni does not manage yet`);
      expect(ran).toEqual(['ssh -G alias']);
    },
  );

  test('refuses an agentproxy node to a caller that is not a person, before it runs anything but ssh -G', async () => {
    const { ran, play } = controllerOf({ ...managed, name: 'm1agentproxy1', type: 'agentproxy' });
    expect(await play({ actor: 'agent' })).toContain(
      'm1agentproxy1 is an agentproxy node, which only the owner applies, and the caller is not a person (agent)',
    );
    expect(await play({ approval: { given: true } })).toContain(
      'an approval given in advance (--yes) is refused',
    );
    expect(ran).toEqual(['ssh -G alias', 'ssh -G alias']);
  });

  test.each<[string, Parameters<ReturnType<typeof controllerOf>['play']>[0], string]>([
    [
      'no approval',
      { approval: undefined },
      'the apply play needs the approval of its preview, and none was given',
    ],
    [
      'no run',
      { task: undefined },
      'the apply play runs only as the apply task of the converge run r1',
    ],
    [
      'another task',
      { task: 'verify' },
      'the apply play runs only as the apply task of the converge run r1',
    ],
    [
      'another run',
      { approval: { runId: 'r2' } },
      'the apply play runs only as the apply task of the converge run r2',
    ],
    [
      'another commit',
      { approval: { commit: 'c0' } },
      'the approval is for the commit c0, not this one',
    ],
    [
      'a verify with no approval',
      { mode: 'verify', approval: undefined },
      'the verify play needs the approval',
    ],
    ['an unknown mode', { mode: 'aply' }, 'the play mode aply is none of preview, apply, verify'],
  ])('refuses a call with %s before it runs anything', async (_, change, said) => {
    const { ran, play } = controllerOf(managed);
    expect(await play(change)).toContain(said);
    expect(ran).toEqual([]);
  });

  test.each<[string, Parameters<ReturnType<typeof controllerOf>['play']>[0], string]>([
    ['another node', { approval: { node: 'm9bast1' } }, 'the approval is for m9bast1, not m1bast1'],
    [
      'other vars',
      { approval: { varsSha256: 'v9' } },
      'the vars file (none) is not what the approved preview used',
    ],
    [
      'a test machine, where the node is real now',
      { approval: { isTestMachine: true } },
      'm1bast1 was a test machine when previewed and is not now; start a new run',
    ],
    [
      'a real node, given in advance',
      { approval: { given: true } },
      'm1bast1 is a real node, so a person approves its preview by its digest; an approval given in advance (--yes) is refused',
    ],
  ])('refuses an approval of %s', async (_, change, said) => {
    expect(await controllerOf(managed).play(change)).toContain(said);
  });

  test.each<
    [
      string,
      {
        readonly status?: string;
        readonly ahead?: string | undefined;
        readonly behind?: string;
        readonly fetch?: string;
      },
      string,
    ]
  >([
    [
      'not committed',
      { status: ' M dash/ops/nodes.json' },
      'dash/ops/nodes.json in /w/demo-records has changes that are not committed',
    ],
    [
      'not pushed',
      { ahead: '1' },
      'dash/ops/nodes.json in /w/demo-records has commits that are not pushed',
    ],
    ['on no upstream branch', { ahead: undefined }, '/w/demo-records has no upstream branch'],
    [
      'whose clone is behind its upstream',
      { behind: '1' },
      'dash/ops/nodes.json in /w/demo-records is behind its upstream branch, which may withdraw a puniManagedFrom; pull first',
    ],
    [
      'whose upstream cannot be fetched',
      { fetch: 'no route' },
      'git fetch in /w/demo-records failed, so whether puniManagedFrom was withdrawn upstream is unknown: no route',
    ],
  ])('refuses a puniManagedFrom %s', async (_, git, said) => {
    expect(await controllerOf(managed, git).play()).toContain(said);
  });

  test('refuses a managed real node with no passing test of its type, before whether puni manages it is read', async () => {
    const { ran, play } = controllerOf(managed, {}, false);
    expect(await play()).toContain(
      'm1bast1 is a real node, applied only once a full test of its type has passed',
    );
    expect(await play()).toContain(
      'run puni dash ops vm test bast at this commit first, without --quick',
    );
    expect(ran).toEqual([
      'ssh -G alias',
      'git -C /w/demo rev-parse --verify c1:infra/ansible',
      'ssh -G alias',
      'git -C /w/demo rev-parse --verify c1:infra/ansible',
    ]);
  });

  test('lets a managed node with its approval past, on to reading the playbooks', async () => {
    const { ran, play } = controllerOf(managed);
    expect(await play()).toContain(reachedTree);
    expect(ran).toEqual([
      'ssh -G alias',
      'git -C /w/demo rev-parse --verify c1:infra/ansible',
      'git -C /w/demo-records fetch --quiet',
      'git -C /w/demo-records status --porcelain -- dash/ops/nodes.json',
      'git -C /w/demo-records rev-list --count @{upstream}..HEAD -- dash/ops/nodes.json',
      'git -C /w/demo-records rev-list --count HEAD..@{upstream} -- dash/ops/nodes.json',
    ]);
  });

  test('a preview needs no approval, and an agent may preview an unmanaged node', async () => {
    const { play } = controllerOf({ ...managed, puniManagedFrom: undefined });
    expect(
      await play({ mode: 'preview', actor: 'agent', approval: undefined, task: undefined }),
    ).toContain(reachedTree);
  });
});

describe('[p10] the converge log', () => {
  /** A credential-shaped sample, built when the test runs so that no file holds one. */
  const githubToken = `${['gh', 'p_'].join('')}${'a1B2'.repeat(9)}`;

  test('a check whose container does not start keeps its reason in the log as [redacted]', async () => {
    const host = createMemoryHost(
      { '/tmp/t1/infra/ansible/controller/Containerfile': 'FROM scratch\n' },
      { home: '/h' },
    );
    const fileSystem = host.services.fileSystem();
    const processRunner = {
      run: (argv: readonly string[]) =>
        ({
          kind: 'exited',
          exitCode: 0,
          stdout:
            argv[0] === 'mktemp' ? '/tmp/t1\n' : argv[3] === 'ls-tree' ? 'infra/ansible\n' : '',
          stderr: '',
        }) as const,
      runAwaited: () =>
        Promise.resolve({ kind: 'unstarted', reason: `docker: ${githubToken}` } as const),
      runAttached: () => ({ kind: 'unstarted', reason: 'not here' }) as const,
    };
    const ambientEnvironment = { variables: () => ({}) };
    const node: PuniOpsNode = { name: 't1bast1', ssh: 'alias', roles: [], type: 'bast' };
    const controller = createConvergeController({
      ids: host.services.ids(),
      processRunner,
      fileSystem,
      hostConfiguration: { read: () => Promise.resolve(undefined) },
      ambientEnvironment,
      clock: host.services.clock(),
      checkoutRegistry: {
        locate: () => ({ root: '/w/demo', type: 'system-state' }),
        resolve: () => ({ root: '/w/demo-records', type: 'system-records' }),
      } as never,
      checkoutFiles: { open: () => ({ describe: () => 'directory' }) } as never,
      nodeInventory: {
        ...{ find: () => node, findByRole: () => node, findTestVm: () => node },
        ...{ list: () => [node], listTestVms: () => [node] },
      },
      testVms: createTestVms({
        processRunner,
        fileSystem,
        ambientEnvironment,
        hostMemory: unusedHostMemory,
      }),
    });

    const checked = await controller
      .check({ node: 't1bast1', inventory: 'records', cwd: '/w/demo' }, 'c1')
      .then(
        () => 'checked',
        (error: unknown) => String(error),
      );

    const logs = '/h/.cache/puni/converge-runs/logs';
    const [log] = fileSystem.list(logs);
    assert(log !== undefined, `${logs} holds no log`);
    expect(checked).toContain(`its whole output is in ${join(logs, log.name)}`);
    expect(fileSystem.readText(join(logs, log.name))).toBe('docker: [redacted]');
  });
});

describe('[p30] the collector', () => {
  /** A controller over a memory host whose telemetry.json holds `file`. */
  const controllerWith = (file: unknown) => {
    const host = createMemoryHost({});
    const fileSystem = host.services.fileSystem();
    const processRunner = host.services.processRunner();
    const ambientEnvironment = { variables: () => ({}) };
    return createConvergeController({
      ids: host.services.ids(),
      processRunner,
      fileSystem,
      hostConfiguration: { read: () => Promise.resolve(file) },
      ambientEnvironment,
      clock: host.services.clock(),
      checkoutRegistry: {} as never,
      checkoutFiles: {} as never,
      nodeInventory: createNodeInventory({ fileSystem }),
      testVms: createTestVms({
        processRunner,
        fileSystem,
        ambientEnvironment,
        hostMemory: unusedHostMemory,
      }),
    });
  };

  test.each([
    [undefined, 'converge sends its spans to a collector, and this host names none'],
    [{ endpoint: 'ftp://x' }, "the host's telemetry.json cannot be used: its endpoint ftp://x"],
  ])('refuses telemetry %j, naming telemetry.json', async (file, said) => {
    let caught: unknown;
    await controllerWith(file)
      .collector()
      .catch((error: unknown) => {
        caught = error;
      });
    expect(String(caught)).toContain(said);
    expect(String(caught)).toContain('telemetry.json');
  });

  test('is read from telemetry.json', async () => {
    expect(await controllerWith({ endpoint: 'http://127.0.0.1:4318/' }).collector()).toBe(
      'http://127.0.0.1:4318',
    );
  });
});

describe('[p20] the test VMs', () => {
  const directory = '/cache/puni/test-vms';
  const find = (text: string | undefined, name: string) => {
    const host = createMemoryHost(text === undefined ? {} : { [`${directory}/nodes.json`]: text });
    return createNodeInventory({ fileSystem: host.services.fileSystem() }).findTestVm(
      directory,
      name,
    );
  };

  test("an inventory names every VM that is up as a test machine of its name's type", () => {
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

  test('lists every VM of the inventory, none when it has none yet, and names one it cannot read', () => {
    const list = (tree: Readonly<Record<string, string>>) =>
      createNodeInventory({ fileSystem: createMemoryHost(tree).services.fileSystem() })
        .listTestVms(directory)
        .map((node) => node.name);
    expect(
      list({ [`${directory}/nodes.json`]: testInventoryText(['t1bast1', 't1plat1']) }),
    ).toEqual(['t1bast1', 't1plat1']);
    expect(list({})).toEqual([]);
    assert.throws(() => list({ [`${directory}/nodes.json/x`]: '' }), /nodes\.json cannot be read/u);
  });

  test('puniManagedFrom is read where it is given, and absent reads as not managed', () => {
    const vm: PuniOpsNode = {
      name: 't1bast1',
      ssh: 't1bast1',
      roles: [],
      type: 'bast',
      test: true,
    };
    const managed: PuniOpsNode = {
      ...vm,
      puniManagedFrom: '2026-12-01T00:00:00Z',
      proxyRootReleased: true,
    };
    expect(find(JSON.stringify({ nodes: [managed] }), 't1bast1')).toEqual(managed);
    const absent = find(JSON.stringify({ nodes: [vm] }), 't1bast1');
    expect([absent.puniManagedFrom, absent.proxyRootReleased]).toEqual([undefined, undefined]);
  });

  test.each([
    [
      { name: 't1bast1', ssh: 't1bast1', roles: [], type: 'bast' },
      'nodes[0] is not a test machine; every test VM says test: true',
    ],
    [
      { name: 't1bast1', ssh: 'prod-bastion', roles: [], type: 'bast', test: true },
      "nodes[0].ssh is not t1bast1; a test VM's SSH alias is its name",
    ],
  ])('an inventory holding %j is refused', (node, problem) => {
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

  test('an inventory is missing until a VM is started, which the error says how to do', () => {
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

  test("a VM lets root log in by the VMs' key too, as a real node does, so a converge can confirm its change", () => {
    expect(userDataText('t1bast1', 'ssh-ed25519 AAAAk puni-test-vm')).toBe(
      [
        ...['#cloud-config', 'hostname: t1bast1', 'disable_root: false', 'users:'],
        ...['  - name: ops', '    shell: /bin/bash', '    sudo: ALL=(ALL) NOPASSWD:ALL'],
        "    ssh_authorized_keys: ['ssh-ed25519 AAAAk puni-test-vm']",
        '  - name: root',
        "    ssh_authorized_keys: ['ssh-ed25519 AAAAk puni-test-vm']",
        'bootcmd:',
        '  - [systemctl, mask, --now, apt-daily.timer, apt-daily-upgrade.timer]',
        '',
      ].join('\n'),
    );
  });

  test.each(['..', '../../x', 't9bast1', 'stray'])(
    'down refuses %j, which is not a VM up started, and removes nothing',
    (name) => {
      const host = createMemoryHost({
        [`${directory}/vms/t1bast1/port`]: '2204\n',
        [`${directory}/vms/stray/disk`]: 'x',
      });
      const vms = createTestVms({
        processRunner: host.services.processRunner(),
        fileSystem: host.services.fileSystem(),
        ambientEnvironment: { variables: () => ({ XDG_CACHE_HOME: '/cache' }) },
        hostMemory: unusedHostMemory,
      });
      let caught: unknown;
      try {
        vms.down(name);
      } catch (error) {
        caught = error;
      }
      expect(String(caught)).toContain(
        `${name} is not a test VM that puni dash ops vm up started; the VMs are t1bast1`,
      );
    },
  );

  test('down removes the VM, forgets the host key SSH learned for its port, and rewrites the names', () => {
    const host = createMemoryHost({ [`${directory}/vms/t1bast1/port`]: '2204\n' });
    const memory = host.services.processRunner();
    const ran: string[] = [];
    const vms = createTestVms({
      processRunner: {
        ...memory,
        run: (argv, options) => {
          ran.push(argv.join(' '));
          return memory.run(argv, options);
        },
      },
      fileSystem: host.services.fileSystem(),
      ambientEnvironment: { variables: () => ({ XDG_CACHE_HOME: '/cache' }) },
      hostMemory: unusedHostMemory,
    });
    vms.down('t1bast1');
    expect(ran).toEqual([
      'docker rm --force puni-vm-t1bast1',
      `ssh-keygen -f ${directory}/known_hosts -R [127.0.0.1]:2204`,
      `rm -rf -- ${directory}/vms/t1bast1`,
    ]);
  });

  test('a VM that does not start is one error line, exit 1', async () => {
    const services = createOpsServices({
      infraTestRecords: {} as never,
      k9sSessions: {} as never,
      testServicesCommands: unusedTestServicesCommands,
      nodeShell: {} as never,
      nodeInventory: {} as never,
      dashOpsConvergeHost: {} as never,
      convergeController: {} as never,
      certificates: {} as never,
      workflowCatalog: {} as never,
      testVms: {
        directory: () => directory,
        up: () => {
          throw new Error('t2bast1 did not answer SSH within five minutes');
        },
        down: () => undefined,
        downAll: () => [],
        names: () => [],
        runAsRoot: () => Promise.reject(new Error('not here')),
        fixtures: () => ({}) as never,
      },
      checkoutRegistry: {
        locate: () => ({ root: '/repo', type: 'system-state' }),
        resolve: () => ({ root: '/repo', type: 'system-state' }),
      } as never,
      checkoutFiles: { open: () => ({ describe: () => 'directory' }) } as never,
    });
    const run = await runTestCliCommand(
      { commands: opsCommandBindings, services },
      'dash ops vm up',
      { kind: 'dash ops vm up', name: 't2bast1', port: 2205 },
      '/repo',
    );
    expect([run.code, run.stderr]).toEqual([
      1,
      'error: t2bast1 did not answer SSH within five minutes\n',
    ]);
  });
});

/**
 * A controller whose repository /w/demo holds, at the commit c1, the files of `committed` by their
 * paths there: `git archive` and `tar` put the archived paths' files where the tree is made.
 */
function controllerOfCommit(committed: Readonly<Record<string, string>>) {
  const host = createMemoryHost({});
  const fileSystem = host.services.fileSystem();
  const ran: string[] = [];
  let archived: readonly string[] = [];
  const exited = (stdout = '') => ({ kind: 'exited', exitCode: 0, stdout, stderr: '' }) as const;
  const tops = (paths: readonly string[]) =>
    paths.filter((top) => Object.keys(committed).some((path) => path.startsWith(`${top}/`)));
  const run = (argv: readonly string[]) => {
    ran.push(argv.join(' '));
    if (argv[3] === 'ls-tree') return exited(tops(argv.slice(argv.indexOf('--') + 1)).join('\n'));
    if (argv[0] === 'mktemp') return exited('/tmp/puni-converge-1\n');
    if (argv[3] === 'archive') archived = argv.slice(argv.indexOf('c1') + 1);
    if (argv[0] === 'tar') {
      for (const [path, text] of Object.entries(committed)) {
        if (archived.some((top) => path.startsWith(`${top}/`)))
          fileSystem.write(join('/tmp/puni-converge-1', path), text);
      }
    }
    return exited();
  };
  const processRunner = {
    run,
    runAwaited: (argv: readonly string[]) => Promise.resolve(run(argv)),
    runAttached: () => ({ kind: 'unstarted', reason: 'not here' }) as const,
  };
  const ambientEnvironment = { variables: () => ({}) };
  const controller = createConvergeController({
    ids: host.services.ids(),
    processRunner,
    fileSystem,
    hostConfiguration: { read: () => Promise.resolve(undefined) },
    ambientEnvironment,
    clock: host.services.clock(),
    checkoutRegistry: { locate: () => ({ root: '/w/demo', type: 'system-state' }) } as never,
    checkoutFiles: { open: () => ({ describe: () => 'directory' }) } as never,
    nodeInventory: {} as never,
    testVms: createTestVms({
      processRunner,
      fileSystem,
      ambientEnvironment,
      hostMemory: unusedHostMemory,
    }),
  });
  return { controller, fileSystem, ran };
}

test('[p20] a scenario finds the units of the tested commit beside infra/ansible', async () => {
  const playbook = '---\n- name: Converge a plat node\n  hosts: plat\n';
  const placement = '{"shares": {"delivery": {"memoryGiB": 3, "processors": 2}}}\n';
  const scenarioReads = async (committed: Readonly<Record<string, string>>) => {
    const { controller, fileSystem, ran } = controllerOfCommit(committed);
    const read = await controller.withTestedTree('/w/demo', 'c1', (ansible) => {
      const units = join(ansible, '..', 'cluster', 'placement.json');
      return Promise.resolve({
        playbook: fileSystem.readText(join(ansible, 'playbooks', 'plat.yml')),
        units: fileSystem.exists(units) ? fileSystem.readText(units) : undefined,
      });
    });
    return { read, ran };
  };
  const both = await scenarioReads({
    'infra/ansible/playbooks/plat.yml': playbook,
    'infra/cluster/placement.json': placement,
  });
  expect(both.read).toEqual({ playbook, units: placement });
  expect(both.ran).toContain(
    'git -C /w/demo archive --format=tar --output /tmp/puni-converge-1/tree.tar c1 infra/ansible infra/cluster',
  );
  expect(both.ran.at(-1)).toBe('rm -rf -- /tmp/puni-converge-1');
  // A commit from before infra/cluster is tested from its playbooks alone.
  const older = await scenarioReads({ 'infra/ansible/playbooks/plat.yml': playbook });
  expect(older.read).toEqual({ playbook, units: undefined });
  expect(older.ran).toContain(
    'git -C /w/demo archive --format=tar --output /tmp/puni-converge-1/tree.tar c1 infra/ansible',
  );
});

describe('[p10] the confirmation of a change to SSH or the firewall', () => {
  const play = {
    ...{ alias: 't1bast1', changeId: 't1bast1-x', keys: ['/v'], agent: false },
    jumpKnownHosts: '/v/jump_known_hosts',
  };

  test("runs the tree's confirm through the play's SSH configuration, each login through the login alias by the keys it may use", () => {
    expect(confirmRun({ ...play, revert: false })).toEqual({
      env: {
        ...{ PUNI_SSH_ARGS: '-F /puni/ssh_config', PUNI_LOGIN_HOST: 't1bast1.puni-login' },
        ...{ PUNI_KEYS: '/v', PUNI_JUMP_KNOWN_HOSTS: '/v/jump_known_hosts' },
      },
      command: ['bun', 'controller/confirm.ts', 't1bast1', 't1bast1-x'],
    });
    expect(confirmRun({ ...play, revert: true }).command).toEqual([
      ...['bun', 'controller/confirm.ts', '--revert', 't1bast1', 't1bast1-x'],
    ]);
    expect(confirmRun({ ...play, keys: [], agent: true, revert: false }).env).toMatchObject({
      PUNI_KEYS: '',
      SSH_AUTH_SOCK: '/run/puni/ssh-agent.sock',
    });
  });

  test("a change id holds only what the node's puni-guard accepts, and the stamp whole", () => {
    expect(changeIdOf('t1bast1', '2026-12-09T101500123Z-abc')).toBe(
      't1bast1-2026-12-09T101500123Z-abc',
    );
    expect(changeIdOf('t1bast1', '2026:12.09')).toBe('t1bast1-2026-12-09');
    const long = 'n'.repeat(80);
    const one = changeIdOf(long, '2026-12-09T101500123Z-abcdef12');
    const other = changeIdOf(long, '2026-12-09T101500124Z-abcdef12');
    expect([one.length <= 64, other.length <= 64, one === other]).toEqual([true, true, false]);
    expect(one).toMatch(/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/u);
  });

  test('is kept on exit 0, and otherwise fails with the last line confirm printed', () => {
    const exited = (exitCode: number, stdout: string) =>
      unconfirmedReason({ kind: 'exited', exitCode, stdout });
    expect(exited(0, 'confirmed c1\n')).toBeUndefined();
    expect(exited(1, 'not confirmed: a fresh login as ops by their key failed\n')).toBe(
      'not confirmed: a fresh login as ops by their key failed',
    );
    expect(exited(3, 't1bast1 knows no change c1\n')).toBe('t1bast1 knows no change c1');
    expect(exited(255, '')).toContain("the node's timer reverts the change");
    expect(unconfirmedReason({ kind: 'unstarted', reason: 'no docker' })).toBe(
      'the confirmation could not start: no docker',
    );
  });

  const confirmed = { kind: 'exited', exitCode: 0, stdout: 'confirmed c1\n' } as const;
  const container = { image: 'i', node: 't1bast1', ansible: '/a', files: '/f', mounts: [] };

  test('after a play that succeeded, decides again before confirming, and a refusal there runs nothing', async () => {
    const seen: string[] = [];
    const kept = await keptOrWhy({
      ...{ container, play, playFailed: false, log: () => '/log' },
      beforeConfirm: () => seen.push('decided'),
      run: (argv) => {
        seen.push(argv.includes('--revert') ? 'revert' : 'confirm');
        return Promise.resolve(confirmed);
      },
    });
    expect([kept, seen]).toEqual([undefined, ['decided', 'confirm']]);
    const refused = keptOrWhy({
      ...{ container, play, playFailed: false, log: () => '/log' },
      beforeConfirm: () => {
        throw new Error('the release was withdrawn');
      },
      run: () => {
        seen.push('ran');
        return Promise.resolve(confirmed);
      },
    });
    await assert.rejects(refused, /the release was withdrawn/u);
    expect(seen).toEqual(['decided', 'confirm']);
  });

  test('after a play that failed, has the node revert its change, deciding nothing, and says what became of it', async () => {
    const seen: string[] = [];
    const after = (stdout: string, exitCode: number) =>
      keptOrWhy({
        ...{ container, play, playFailed: true, log: () => '/log' },
        beforeConfirm: () => seen.push('decided'),
        run: (argv) => {
          seen.push(argv.includes('--revert') ? 'revert' : 'confirm');
          return Promise.resolve({ kind: 'exited', exitCode, stdout } as const);
        },
      });
    expect(await after('reverted c1: the node put back what the play changed\n', 0)).toBe(
      'its change to SSH or the firewall is not kept (reverted c1: the node put back what the play changed)',
    );
    expect(await after("not reverted: the node answered 'incomplete c1'\n", 1)).toBe(
      "its change to SSH or the firewall was not reverted: not reverted: the node answered 'incomplete c1'; see /log",
    );
    expect(seen).toEqual(['revert', 'revert']);
  });
});
