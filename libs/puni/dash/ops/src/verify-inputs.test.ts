import { describe, expect, test } from 'bun:test';
import { joinCaseFiles } from './case-files';
import type { PuniCaseFile } from './verify-cases';
import {
  playbookRoles,
  playbookVars,
  verifyExtraVars,
  verifyPlayEnv,
  verifySandbox,
  verifyPlayProblem,
  verifyVarsProblem,
} from './verify-inputs';

const playbook = `---
- name: Converge an agentproxy node
  hosts: agentproxy
  vars:
    base_ssh_from: ['{{ agent_proxy_bastion_address }}']
    caddy_http3: false
  roles:
    - guard
    - role: base
  tasks:
    - name: Make the users the firewall names
      ansible.builtin.include_role:
        name: '{{ item }}'
        tasks_from: user
      loop: [clawpatrol, caddy]
    - name: Limit the first collector's port
      ansible.builtin.include_role:
        name: gateway_collectors
        tasks_from: firewall
  post_tasks:
    - name: Change SSH and the firewall
      ansible.builtin.import_role:
        name: guard
        tasks_from: change
`;

const file = (id: string, user: string, key: string): PuniCaseFile => ({
  cases: [
    {
      id,
      leaf: '040.2',
      claim: 'A claim.',
      probe: { kind: 'user', name: user },
      expect: { present: true },
    },
  ],
  roles: { base: [id] },
  inventory: {
    listening: [{ protocol: 'tcp', port: 22, process: 'sshd' }],
    services: [`${user}.service`],
    users: [user],
    authorizedKeys: { root: [key], [user]: [key] },
    nftTables: [`inet ${user}`],
    packages: [user],
  },
  scenarios: [{ path: `tests/${user}.sh`, leaf: '040.4', claim: 'A scenario.' }],
});

describe('[p10] what verify reads from a playbook', () => {
  test('the roles it runs, in order, once each, a loop standing for each of its items', () => {
    expect(playbookRoles(playbook)).toEqual([
      'guard',
      'base',
      'clawpatrol',
      'caddy',
      'gateway_collectors',
    ]);
  });

  test("its first play's vars, templates kept", () => {
    expect(playbookVars(playbook)).toEqual({
      base_ssh_from: ['{{ agent_proxy_bastion_address }}'],
      caddy_http3: false,
    });
  });

  test('no vars from a playbook without them', () => {
    expect(playbookVars('- hosts: all\n')).toEqual({});
  });
});

describe('[p10] the verify play extra vars', () => {
  test("hold the cases' probes, the lists under Ansible's names, and the files that fill them", () => {
    const vars = verifyExtraVars(
      file('common.a', 'one', '{{ keys }}'),
      { defaults: ['/work/roles/base/defaults/main.yml'], vars: [] },
      '/puni/play-vars.json',
    );
    expect(vars).toEqual({
      verify_cases: [
        { id: 'common.a', probe: { kind: 'user', name: 'one' }, expect: { present: true } },
      ],
      verify_inventory: {
        listening: [{ protocol: 'tcp', port: 22, process: 'sshd' }],
        services: ['one.service'],
        users: ['one'],
        authorized_keys: { root: ['{{ keys }}'], one: ['{{ keys }}'] },
        nft_tables: ['inet one'],
        packages: ['one'],
      },
      verify_role_files: { defaults: ['/work/roles/base/defaults/main.yml'], vars: [] },
      verify_play_vars_file: '/puni/play-vars.json',
      verify_sandbox: verifySandbox,
    });
  });

  test('give the sandbox its own PID namespace, so a case cannot signal a process of the node', () => {
    expect(verifySandbox[0]).toBe('systemd-run');
    expect(verifySandbox).toContain('--property=PrivatePIDs=yes');
    expect(verifySandbox).toContain('--property=ProtectSystem=strict');
    expect(verifySandbox).toContain('--property=CapabilityBoundingSet=CAP_DAC_READ_SEARCH');
  });

  test("give the sandbox its own /dev and IPC, so a case cannot write the node's shared memory", () => {
    expect(verifySandbox).toContain('--property=PrivateDevices=yes');
    expect(verifySandbox).toContain('--property=PrivateIPC=yes');
    // PrivateDevices keeps the node's /dev/shm, writable.
    expect(verifySandbox).toContain('--property=TemporaryFileSystem=/dev/shm');
  });

  test('send no task result to telemetry, where a resolved key list would go', () => {
    expect(verifyPlayEnv('http://127.0.0.1:4318')).toMatchObject({
      ANSIBLE_OPENTELEMETRY_DISABLE_LOGS: 'true',
      ANSIBLE_OPENTELEMETRY_DISABLE_ATTRIBUTES_IN_LOGS: 'true',
    });
  });
});

describe('[p10] the common case file joined to a type', () => {
  test("joins the '*' key lists as it joins a user's", () => {
    const withStar = (one: PuniCaseFile, star: string): PuniCaseFile => ({
      ...one,
      inventory: {
        ...one.inventory,
        authorizedKeys: { ...one.inventory.authorizedKeys, '*': [star] },
      },
    });
    const joined = joinCaseFiles(
      withStar(file('common.a', 'one', 'K1'), '{{ a }}'),
      withStar(file('bast.b', 'two', 'K2'), '{{ b }}'),
    );
    expect(joined.inventory.authorizedKeys['*']).toEqual(['{{ a }}', '{{ b }}']);
  });

  test("is the common file's cases, lists and scenarios, then the type's, keys joined by user", () => {
    const joined = joinCaseFiles(file('common.a', 'one', 'K1'), file('bast.b', 'two', 'K2'));
    expect(joined.cases.map((one) => one.id)).toEqual(['common.a', 'bast.b']);
    expect(joined.inventory.users).toEqual(['one', 'two']);
    expect(joined.inventory.authorizedKeys).toEqual({
      root: ['K1', 'K2'],
      one: ['K1'],
      two: ['K2'],
    });
    expect(joined.inventory.packages).toEqual(['one', 'two']);
    expect(joined.scenarios.map((one) => one.path)).toEqual(['tests/one.sh', 'tests/two.sh']);
  });
});

const readingPlay = `---
- name: Verify
  hosts: all
  become: true
  gather_facts: false
  vars:
    sandbox: [systemd-run]
  tasks:
    - name: 'Verify: stat files'
      ansible.builtin.stat:
        path: /etc/hostname
      register: stats
    - name: 'Verify: run commands'
      ansible.builtin.command:
        argv: '{{ verify_sandbox + ["--", "id"] }}'
      changed_when: false
    - name: 'Verify: show services'
      ansible.builtin.command:
        argv: [systemctl, show, '{{ unit }}']
      changed_when: false
      failed_when: false
`;

describe('[p10] the verify play a commit holds', () => {
  test('passes when it reads alone', () => {
    expect(verifyPlayProblem(readingPlay)).toBeUndefined();
  });

  test.each([
    [
      'a module that writes',
      readingPlay.replace(
        'ansible.builtin.stat:\n        path: /etc/hostname',
        'ansible.builtin.copy:\n        dest: /etc/hostname\n        content: x',
      ),
      'the task "Verify: stat files" runs ansible.builtin.copy, which may change the node',
    ],
    [
      'a command that may report a change',
      readingPlay.replace('      changed_when: false\n', ''),
      'the task "Verify: run commands" runs a command without changed_when: false',
    ],
    [
      'a block of tasks',
      readingPlay.replace(
        "    - name: 'Verify: stat files'",
        "    - name: 'Verify: grouped'\n      block: []\n    - name: 'Verify: stat files'",
      ),
      'the task "Verify: grouped" runs block, which may change the node',
    ],
    [
      'handlers',
      `${readingPlay}  handlers: []\n`,
      'its play "Verify" holds handlers, which verify does not run',
    ],
    ['no plays', 'not: a list', 'it is not a list of plays'],
    [
      'a command outside the sandbox that is not a reading one',
      readingPlay.replace('[systemctl, show,', '[systemctl, restart,'),
      'the task "Verify: show services" runs systemctl restart, which is not a reading command',
    ],
    [
      'a command given as one line',
      readingPlay.replace("argv: [systemctl, show, '{{ unit }}']", 'cmd: systemctl show ssh'),
      'the task "Verify: show services" runs no argv list of a reading command and no sandboxed one',
    ],
    [
      'a sandbox it widens',
      readingPlay.replace('["--", "id"]', '["--property=PrivatePIDs=no", "--", "id"]'),
      'the task "Verify: run commands" sets a property of the sandbox',
    ],
    [
      'a template that is not the sandbox',
      readingPlay.replace('verify_sandbox + ', 'other + '),
      'the task "Verify: run commands" runs no argv list of a reading command and no sandboxed one',
    ],
  ])('refuses %s, naming it', (_, text, problem) => {
    expect(verifyPlayProblem(text)).toBe(problem);
  });
});

describe('[p10] the vars file verify takes', () => {
  test('may give any variable verify does not set itself', () => {
    expect(verifyVarsProblem({ verify_root_keys: [], base_packages: [] })).toBeUndefined();
  });

  test.each([
    'verify_versions',
    'verify_cases',
    'verify_inventory',
    'verify_role_files',
    'verify_play_vars_file',
    'verify_sandbox',
    '__verify_cases',
  ])('refuses %s, which verify sets', (name) => {
    expect(verifyVarsProblem({ [name]: {} })).toBe(
      `the vars file sets ${name}, which verify sets itself`,
    );
  });
});
