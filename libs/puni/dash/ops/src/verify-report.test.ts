import assert from 'node:assert/strict';
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { PuniCaseFile, PuniVerifyCase } from './verify-cases';
import { type PuniVerifyBaseline, readBaseline, readVerifyRun, verifyTasks } from './verify-report';

/** Passes when what `run` throws says `said`. */
const throwsSaying = (run: () => unknown, said: string) => {
  assert.throws(run, (cause: unknown) => cause instanceof Error && cause.message.includes(said));
};

const node = 't1bast1';

// A key blob and its fingerprint, as ssh-keygen -l prints it.
const keyBlob = (body: string) =>
  Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from(`ssh-ed25519${body}`)]).toString('base64');
const blob = keyBlob('a-test-key');
const fingerprint = `SHA256:${createHash('sha256').update(Buffer.from(blob, 'base64')).digest('base64').replace(/=+$/u, '')}`;
const otherBlob = keyBlob('another-test-key');

/** What a sandboxed probe prints first, once its sandbox started it. */
const started = 'Verify: started';

const baseline: PuniVerifyBaseline = {
  image: 'ubuntu-26.04 release-20261129',
  packages: ['openssh-server'],
  services: ['ssh.service', 'getty@.service'],
  users: ['root'],
  nftTables: [],
  listening: [{ protocol: 'tcp', port: 22, process: 'sshd' }],
};

const caseOf = (
  id: string,
  probe: PuniVerifyCase['probe'],
  expect: Readonly<Record<string, unknown>>,
): PuniVerifyCase => ({
  id,
  leaf: '040.2',
  claim: `the claim of ${id}`,
  probe,
  expect,
});

const cases: readonly PuniVerifyCase[] = [
  caseOf(
    'bast.file',
    { kind: 'file', path: '/etc/f' },
    {
      exists: true,
      mode: '0644',
      owner: 'root',
      matches: ['^Match User jump$'],
      excludes: ['PermitTTY yes'],
    },
  ),
  caseOf('bast.gone', { kind: 'file', path: '/etc/gone' }, { exists: false }),
  caseOf('bast.unit', { kind: 'service', unit: 'ssh.service' }, { active: true, enabled: true }),
  caseOf(
    'bast.sshd',
    { kind: 'sshd', user: 'jump' },
    { settings: { permitopen: '{{ forwards }}', permittty: 'no' } },
  ),
  caseOf(
    'bast.nft',
    { kind: 'nft', family: 'inet', table: 'puni' },
    { present: true, matches: ['policy drop'] },
  ),
  caseOf(
    'bast.user',
    { kind: 'user', name: 'jump' },
    { present: true, shell: '/usr/sbin/nologin' },
  ),
  caseOf('bast.pkg', { kind: 'package', name: 'nftables' }, { present: true }),
  caseOf('bast.port', { kind: 'port', address: '127.0.0.1', port: 8080 }, { reached: false }),
  caseOf('bast.cmd', { kind: 'command', argv: ['id'] }, { stdout: ['uid=0'] }),
  caseOf('bast.unresolved', { kind: 'file', path: '{{ nope }}' }, { exists: true }),
];

const file: PuniCaseFile = {
  cases,
  roles: { bastion: ['bast'] },
  inventory: {
    listening: [],
    services: ['otelcol-contrib.service'],
    users: ['jump'],
    authorizedKeys: { root: ['{{ keys }}'] },
    nftTables: ['inet puni'],
    packages: ['{{ base_packages }}'],
  },
  scenarios: [],
};

/** What the verify play reports when every case and list holds. */
function goodTasks(): Record<string, unknown> {
  const rendered = cases.map((one) =>
    one.id === 'bast.sshd'
      ? { ...one, expect: { settings: { permitopen: '192.0.2.5:22', permittty: 'no' } } }
      : one,
  );
  const looped = (kind: string, extra: (one: PuniVerifyCase) => object) => ({
    results: rendered
      .filter((one) => one.probe.kind === kind)
      .map((one) => ({ ['item']: one, ...extra(one) })),
  });
  return {
    [verifyTasks.resolveCases]: {
      results: rendered.map((one, index) =>
        one.id === 'bast.unresolved'
          ? { ['item']: index, failed: true, msg: "'nope' is undefined" }
          : { ['item']: index, msg: one },
      ),
    },
    [verifyTasks.resolveInventory]: {
      results: [
        { ['item']: 'listening', msg: [] },
        { ['item']: 'services', msg: ['otelcol-contrib.service'] },
        { ['item']: 'users', msg: ['jump'] },
        { ['item']: 'authorized_keys', msg: { root: [[`ssh-ed25519 ${blob} owner`]] } },
        { ['item']: 'nft_tables', msg: ['inet puni'] },
        { ['item']: 'packages', msg: [['nftables', 'curl']] },
      ],
    },
    [verifyTasks.statFiles]: looped('file', (one) => ({
      stat:
        one.id === 'bast.gone'
          ? { exists: false }
          : { exists: true, mode: '0644', pw_name: 'root', gr_name: 'root', isreg: true },
    })),
    [verifyTasks.readFiles]: {
      results: [
        {
          ['item']: { ['item']: cases[0] },
          content: Buffer.from('Match User jump\n  PermitTTY no\n').toString('base64'),
        },
      ],
    },
    [verifyTasks.showServices]: looped('service', () => ({
      rc: 0,
      stdout: 'LoadState=loaded\nActiveState=active\nUnitFileState=enabled',
    })),
    [verifyTasks.readSshd]: looped('sshd', () => ({
      rc: 0,
      stdout: 'port 22\npermitopen 192.0.2.5:22\npermittty no',
    })),
    [verifyTasks.listNft]: looped('nft', () => ({
      rc: 0,
      stdout:
        'table inet puni {\n  chain input {\n    type filter hook input priority filter; policy drop;\n  }\n}',
    })),
    [verifyTasks.tryPorts]: looped('port', () => ({ rc: 0, stdout: `${started}\nrefused` })),
    [verifyTasks.runCommands]: looped('command', () => ({
      rc: 0,
      stdout: `${started}\nuid=0(root)`,
    })),
    [verifyTasks.listAccounts]: {
      ansible_facts: {
        getent_passwd: {
          root: ['x', '0', '0', 'root', '/root', '/bin/bash'],
          daemon: ['x', '1', '1', 'daemon', '/usr/sbin', '/usr/sbin/nologin'],
          jump: ['x', '1000', '1000', '', '/home/jump', '/usr/sbin/nologin'],
          nobody: ['x', '65534', '65534', 'nobody', '/nonexistent', '/usr/sbin/nologin'],
        },
      },
    },
    [verifyTasks.listPackages]: { rc: 0, stdout: 'nftables\tii \nvim\trc ' },
    [verifyTasks.listManualPackages]: { rc: 0, stdout: 'openssh-server\nnftables\ncurl' },
    [verifyTasks.listSockets]: {
      rc: 0,
      stdout: [
        'tcp   LISTEN 0      4096          0.0.0.0:22         0.0.0.0:*    users:(("sshd",pid=1234,fd=3),("systemd",pid=1,fd=71))',
        'tcp   LISTEN 0      4096             [::]:22            [::]:*    users:(("sshd",pid=1234,fd=4))',
      ].join('\n'),
    },
    [verifyTasks.listEnabledUnits]: {
      rc: 0,
      stdout:
        'ssh.service enabled enabled\ngetty@.service enabled enabled\notelcol-contrib.service enabled enabled',
    },
    [verifyTasks.listRunningServices]: {
      rc: 0,
      stdout:
        'ssh.service loaded active running OpenBSD Secure Shell server\ngetty@tty1.service loaded active running Getty on tty1',
    },
    [verifyTasks.listNftTables]: { rc: 0, stdout: 'table inet puni' },
    [verifyTasks.readShells]: {
      content: Buffer.from('# /etc/shells\n/bin/sh\n/bin/bash\n').toString('base64'),
    },
    [verifyTasks.statAuthorizedKeys]: { results: keyStats() },
    [verifyTasks.readAuthorizedKeys]: {
      results: [
        {
          ['item']: { stat: { path: '/root/.ssh/authorized_keys' } },
          content: Buffer.from(`# keys\nssh-ed25519 ${blob} owner\n`).toString('base64'),
        },
      ],
    },
  };
}

/** The play's stat of every home's two key files: root's first holds a key; `found` adds more. */
function keyStats(found: Readonly<Record<string, { isreg: boolean }>> = {}) {
  return ['/root', '/usr/sbin', '/home/jump', '/nonexistent'].flatMap((home) =>
    ['authorized_keys', 'authorized_keys2'].map((file) => {
      const path = `${home}/.ssh/${file}`;
      const there = path === '/root/.ssh/authorized_keys' ? { isreg: true } : found[path];
      // Ansible's stat of a path that is not there names no path: its loop item does.
      return {
        ['item']: path,
        stat: there === undefined ? { exists: false } : { path, exists: true, ...there },
      };
    }),
  );
}

const runOf = (tasks: Record<string, unknown>, exitCode = 0) => ({
  exitCode,
  stdout: JSON.stringify({
    plays: [
      {
        tasks: Object.entries(tasks).map(([name, outcome]) => ({
          task: { name },
          hosts: { [node]: outcome },
        })),
      },
    ],
    stats: { [node]: { failures: 0, unreachable: 0 } },
  }),
});

const verdictOf = (tasks: Record<string, unknown>, exitCode = 0) =>
  readVerifyRun(node, runOf(tasks, exitCode), file, baseline);

const failing = (tasks: Record<string, unknown>) => {
  const read = verdictOf(tasks);
  return [
    ...read.cases.filter((one) => !one.passed).map((one) => `${one.id}: ${one.reason ?? ''}`),
    ...read.inventory.filter((one) => !one.passed).map((one) => `${one.list}: ${one.reason ?? ''}`),
  ];
};

type Fixture = Record<string, unknown>;

/** What a fixture holds at one step, a key or an index. */
function stepInto(at: unknown, step: string | number): unknown {
  if (typeof at !== 'object' || at === null)
    throw new Error(`the fixture has nothing at ${String(step)}`);
  const found: unknown = Reflect.get(at, step);
  return found;
}

/** Sets the value at `path` in a fixture, each step a key or an index. */
function put(tasks: Fixture, path: readonly (string | number)[], value: unknown): void {
  const last = path.at(-1);
  const at = path.slice(0, -1).reduce<unknown>(stepInto, tasks);
  if (last === undefined || typeof at !== 'object' || at === null) {
    throw new Error(`the fixture has nothing at ${path.join('.')}`);
  }
  Reflect.set(at, last, value);
}

/** Appends text to the text at `path` in a fixture. */
function append(tasks: Fixture, path: readonly (string | number)[], text: string): void {
  const at = path.reduce<unknown>(stepInto, tasks);
  if (typeof at !== 'string') throw new Error(`the fixture has no text at ${path.join('.')}`);
  put(tasks, path, at + text);
}

const edit = (change: (tasks: Fixture) => void) => {
  const tasks = goodTasks();
  change(tasks);
  return tasks;
};

describe('[p10] reading a verify run', () => {
  test('passes every case and list that holds, and fails a case whose values do not resolve', () => {
    expect(failing(goodTasks())).toEqual([
      "bast.unresolved: its values do not resolve: 'nope' is undefined",
    ]);
    const read = verdictOf(goodTasks());
    expect(read.failed).toBeUndefined();
    expect(read.cases[0]).toEqual({
      id: 'bast.file',
      leaf: '040.2',
      claim: 'the claim of bast.file',
      passed: true,
    });
  });

  test.each([
    [
      'a flag whose template resolves to text',
      (tasks: Fixture) => {
        put(
          tasks,
          [verifyTasks.resolveCases, 'results', 2, 'msg'],
          caseOf('bast.unit', { kind: 'service', unit: 'ssh.service' }, { active: 'yes' }),
        );
      },
      'bast.unit: its expect.active resolves to text, not true or false',
    ],
    [
      'a file of another mode',
      (tasks: Fixture) => {
        put(tasks, [verifyTasks.statFiles, 'results', 0, 'stat', 'mode'], '0666');
      },
      'bast.file: its mode is 0666, not 0644',
    ],
    [
      'a file whose content lacks a line',
      (tasks: Fixture) => {
        put(
          tasks,
          [verifyTasks.readFiles, 'results', 0, 'content'],
          Buffer.from('x').toString('base64'),
        );
      },
      'bast.file: its content does not match expect.matches[0], ^Match User jump$',
    ],
    [
      'a file holding what it must not',
      (tasks: Fixture) => {
        put(
          tasks,
          [verifyTasks.readFiles, 'results', 0, 'content'],
          Buffer.from('Match User jump\nPermitTTY yes\n').toString('base64'),
        );
      },
      'bast.file: its content matches expect.excludes[0], PermitTTY yes',
    ],
    [
      'a file that should be gone',
      (tasks: Fixture) => {
        put(tasks, [verifyTasks.statFiles, 'results', 1, 'stat'], { exists: true, mode: '0644' });
      },
      'bast.gone: it exists',
    ],
    [
      'a stopped service',
      (tasks: Fixture) => {
        put(
          tasks,
          [verifyTasks.showServices, 'results', 0, 'stdout'],
          'LoadState=loaded\nActiveState=inactive\nUnitFileState=enabled',
        );
      },
      'bast.unit: it is inactive, not active',
    ],
    [
      'an sshd setting that differs',
      (tasks: Fixture) => {
        put(tasks, [verifyTasks.readSshd, 'results', 0, 'stdout'], 'permitopen any\npermittty no');
      },
      'bast.sshd: sshd gives jump permitopen any, not 192.0.2.5:22',
    ],
    [
      'a missing nft table',
      (tasks: Fixture) => {
        put(tasks, [verifyTasks.listNft, 'results', 0], {
          ['item']: cases[4],
          rc: 1,
          stdout: '',
          stderr: 'Error: No such file or directory\nlist table inet puni',
        });
      },
      'bast.nft: the table inet puni is not loaded',
    ],
    [
      'a user with another shell',
      (tasks: Fixture) => {
        put(
          tasks,
          [verifyTasks.listAccounts, 'ansible_facts', 'getent_passwd', 'jump', 5],
          '/bin/bash',
        );
      },
      'bast.user: its shell is /bin/bash, not what expect.shell gives',
    ],
    [
      'a package removed but configured',
      (tasks: Fixture) => {
        put(tasks, [verifyTasks.listPackages, 'stdout'], 'nftables\trc ');
      },
      'bast.pkg: it is not installed',
    ],
    [
      'a port that answers',
      (tasks: Fixture) => {
        put(tasks, [verifyTasks.tryPorts, 'results', 0, 'stdout'], `${started}\nreached`);
      },
      'bast.port: it is reached',
    ],
    [
      'a command whose output differs',
      (tasks: Fixture) => {
        put(tasks, [verifyTasks.runCommands, 'results', 0, 'stdout'], `${started}\nuid=1000(ops)`);
      },
      'bast.cmd: its output does not match expect.stdout[0], uid=0',
    ],
    [
      'a command that exits otherwise',
      (tasks: Fixture) => {
        put(tasks, [verifyTasks.runCommands, 'results', 0, 'rc'], 1);
      },
      'bast.cmd: it exits 1, not 0',
    ],
    [
      'a port probe that printed nothing',
      (tasks: Fixture) => {
        put(tasks, [verifyTasks.tryPorts, 'results', 0, 'stdout'], started);
      },
      'bast.port: the port probe did not run: it printed nothing',
    ],
    [
      'a port probe that could not switch user',
      (tasks: Fixture) => {
        put(tasks, [verifyTasks.tryPorts, 'results', 0], {
          ['item']: cases[7],
          rc: 1,
          stdout: '',
          stderr: 'runuser: user nobody does not exist\nmore',
        });
      },
      'bast.port: its sandbox did not start it: runuser: user nobody does not exist',
    ],
    [
      'an nft listing that failed otherwise',
      (tasks: Fixture) => {
        put(tasks, [verifyTasks.listNft, 'results', 0], {
          ['item']: cases[4],
          rc: 1,
          stdout: '',
          stderr: 'Error: syntax error, unexpected junk',
        });
      },
      'bast.nft: nft could not list it: Error: syntax error, unexpected junk',
    ],
    [
      'a service enabled only until reboot',
      (tasks: Fixture) => {
        put(
          tasks,
          [verifyTasks.showServices, 'results', 0, 'stdout'],
          'LoadState=loaded\nActiveState=active\nUnitFileState=enabled-runtime',
        );
      },
      'bast.unit: it is enabled-runtime, not enabled',
    ],
  ])('fails a case on %s, naming it', (_, change, reason) => {
    expect(failing(edit(change))).toContain(reason);
  });

  test.each([
    [
      'a listener no list allows',
      (tasks: Fixture) => {
        append(
          tasks,
          [verifyTasks.listSockets, 'stdout'],
          '\nudp   UNCONN 0 0 192.0.2.15%ens3:5353 0.0.0.0:* users:(("avahi-daemon",pid=9,fd=1))',
        );
      },
      'listening: udp 192.0.2.15:5353 (avahi-daemon)',
    ],
    [
      'an enabled unit no list allows',
      (tasks: Fixture) => {
        append(tasks, [verifyTasks.listEnabledUnits, 'stdout'], '\nsnapd.service enabled enabled');
      },
      'services: snapd.service',
    ],
    [
      'a login account no list allows',
      (tasks: Fixture) => {
        put(
          tasks,
          [verifyTasks.listAccounts, 'ansible_facts', 'getent_passwd', 'mallory'],
          ['x', '0', '0', '', '/home/mallory', '/bin/sh'],
        );
      },
      'users: mallory',
    ],
    [
      'a key no list allows',
      (tasks: Fixture) => {
        put(
          tasks,
          [verifyTasks.readAuthorizedKeys, 'results', 0, 'content'],
          Buffer.from(`ssh-ed25519 ${blob} owner\nssh-ed25519 ${otherBlob} stranger\n`).toString(
            'base64',
          ),
        );
      },
      'authorized_keys: root',
    ],
    [
      'an nft table no list allows',
      (tasks: Fixture) => {
        append(tasks, [verifyTasks.listNftTables, 'stdout'], '\ntable inet filter');
      },
      'nft_tables: inet filter',
    ],
    [
      'a package installed by hand that no list allows',
      (tasks: Fixture) => {
        append(tasks, [verifyTasks.listManualPackages, 'stdout'], '\nnmap');
      },
      'packages: nmap',
    ],
  ])('fails the inventory on %s, naming it', (_, change, named) => {
    const [list, found] = named.split(': ') as [string, string];
    const read = verdictOf(edit(change)).inventory.find((one) => one.list === list);
    expect(read?.passed).toBe(false);
    expect(read?.found.join('\n')).toContain(found);
  });

  const kernelHeld = '\nudp   UNCONN 0 0 0.0.0.0:8472 0.0.0.0:*';
  const listening = (msg: unknown) => (t: Fixture) => {
    append(t, [verifyTasks.listSockets, 'stdout'], kernelHeld);
    put(t, [verifyTasks.resolveInventory, 'results', 0, 'msg'], msg);
  };
  const listeningOf = (change: (t: Fixture) => void) =>
    verdictOf(edit(change)).inventory.find((one) => one.list === 'listening');

  test('allows a listener the kernel holds, with no process, only where an entry says none', () => {
    expect(listeningOf(listening([]))?.found).toEqual(['udp 0.0.0.0:8472 ()']);
    expect(listeningOf(listening([{ protocol: 'udp', port: 8472, process: 'sshd' }]))?.passed).toBe(
      false,
    );
    expect(listeningOf(listening([{ protocol: 'udp', port: 8472, process: '' }]))?.passed).toBe(
      true,
    );
    expect(listeningOf(listening([{ protocol: 'udp', port: 8472, process: '*' }]))?.passed).toBe(
      true,
    );
  });

  test("allows each user the keys a resolved '*' mapping gives them", () => {
    const keysOf = (msg: unknown) =>
      verdictOf(
        edit((t: Fixture) => {
          put(t, [verifyTasks.resolveInventory, 'results', 3, 'msg'], msg);
        }),
      ).inventory.find((one) => one.list === 'authorized_keys');
    expect(keysOf({ root: [], '*': [{ root: [`ssh-ed25519 ${blob} owner`] }] })?.passed).toBe(true);
    expect(keysOf({ root: [], '*': [{ jump: [`ssh-ed25519 ${blob} owner`] }] })?.found).toEqual([
      `root: ${fingerprint}`,
    ]);
    expect(keysOf({ root: [], '*': ['not a mapping'] })?.reason ?? '').toContain(
      'authorized_keys.*',
    );
    expect(keysOf({ root: [], '*': [{ root: 'one key, not a list' }] })?.reason ?? '').toContain(
      'authorized_keys.*',
    );
  });

  test('names a key it refuses by its fingerprint alone', () => {
    const tasks = edit((t: Fixture) => {
      put(t, [verifyTasks.resolveInventory, 'results', 3, 'msg'], { root: [] });
    });
    const read = verdictOf(tasks).inventory.find((one) => one.list === 'authorized_keys');
    expect(read?.found).toEqual([`root: ${fingerprint}`]);
  });

  test('fails a list whose values do not resolve', () => {
    const tasks = edit((t: Fixture) => {
      put(t, [verifyTasks.resolveInventory, 'results', 5], {
        ['item']: 'packages',
        failed: true,
        msg: "'base_packages' is undefined",
      });
    });
    const read = verdictOf(tasks).inventory.find((one) => one.list === 'packages');
    expect(read).toMatchObject({
      passed: false,
      reason: "its values do not resolve: 'base_packages' is undefined",
    });
  });

  test('fails every case and list a play that never ran reports nothing of', () => {
    const read = readVerifyRun(node, { exitCode: 4, stdout: 'not json' }, file, baseline);
    expect(read.failed).toBe('ansible-playbook exited 4 without a report');
    expect(read.cases.every((one) => !one.passed)).toBe(true);
    expect(read.inventory.every((one) => !one.passed)).toBe(true);
  });

  test('fails a run in which a reading task failed', () => {
    const tasks = edit((t: Fixture) => {
      put(t, [verifyTasks.listSockets], { failed: true, msg: 'ss: not found' });
    });
    expect(verdictOf(tasks, 2).failed).toBe(`the task "${verifyTasks.listSockets}" failed`);
  });

  test('fails a run that never reached the node', () => {
    const tasks = { [verifyTasks.resolveCases]: { unreachable: true, msg: 'timed out' } };
    expect(verdictOf(tasks, 4).failed).toBe(
      `the node could not be reached at the task "${verifyTasks.resolveCases}"`,
    );
  });
});

describe('[p10] reading a verify run, guarding its verdict', () => {
  const listeningWith = (line: string, allowed: unknown) =>
    verdictOf(
      edit((t: Fixture) => {
        append(t, [verifyTasks.listSockets, 'stdout'], `\n${line}`);
        put(t, [verifyTasks.resolveInventory, 'results', 0, 'msg'], allowed);
      }),
    ).inventory.find((one) => one.list === 'listening');
  const keysWith = (content: string) =>
    verdictOf(
      edit((t: Fixture) => {
        put(
          t,
          [verifyTasks.readAuthorizedKeys, 'results', 0, 'content'],
          Buffer.from(content).toString('base64'),
        );
      }),
    ).inventory.find((one) => one.list === 'authorized_keys');

  test('fails the play when a task reports a change, itself or in its loop', () => {
    const own = edit((t: Fixture) => {
      put(t, [verifyTasks.listPackages, 'changed'], true);
    });
    expect(verdictOf(own).failed).toBe(`the task "${verifyTasks.listPackages}" reports a change`);
    const looped = edit((t: Fixture) => {
      put(t, [verifyTasks.runCommands, 'results', 0, 'changed'], true);
    });
    expect(verdictOf(looped).failed).toBe(`the task "${verifyTasks.runCommands}" reports a change`);
  });

  test('fails the play when a resolved case is another than the one at its place', () => {
    const swapped = edit((t: Fixture) => {
      put(t, [verifyTasks.resolveCases, 'results', 6, 'msg'], cases[7]);
    });
    const read = verdictOf(swapped);
    expect(read.failed).toBe('the play resolved bast.port in the place of bast.pkg');
    expect(read.cases.find((one) => one.id === 'bast.pkg')?.passed).toBe(false);
  });

  test('counts a held package as installed', () => {
    const held = edit((t: Fixture) => {
      put(t, [verifyTasks.listPackages, 'stdout'], 'nftables\thi ');
    });
    expect(failing(held)).not.toContain('bast.pkg: it is not installed');
  });

  test('allows an instance of a unit whose instance holds dots', () => {
    const read = verdictOf(
      edit((t: Fixture) => {
        append(
          t,
          [verifyTasks.listRunningServices, 'stdout'],
          '\nworker@node.example.service loaded active running Worker',
        );
        put(
          t,
          [verifyTasks.resolveInventory, 'results', 1, 'msg'],
          ['otelcol-contrib.service', 'worker@.service'],
        );
      }),
    ).inventory.find((one) => one.list === 'services');
    expect(read?.found).toEqual([]);
  });

  test("names no value a '*' entry resolved to", () => {
    const read = verdictOf(
      edit((t: Fixture) => {
        put(t, [verifyTasks.resolveInventory, 'results', 3, 'msg'], {
          root: [],
          '*': ['a-secret-value'],
        });
      }),
    ).inventory.find((one) => one.list === 'authorized_keys');
    expect(read?.reason).toBe(
      'authorized_keys.* resolves to text, not a mapping of user to a list of keys',
    );
  });

  test.each([verifyTasks.statAuthorizedKeys, verifyTasks.readAuthorizedKeys])(
    'fails the authorized keys when the play reports no %s',
    (name) => {
      const tasks = goodTasks();
      Reflect.deleteProperty(tasks, name);
      const read = verdictOf(tasks).inventory.find((one) => one.list === 'authorized_keys');
      expect(read).toMatchObject({ passed: false, reason: 'the play reports no keys read' });
    },
  );

  test('fingerprints the key after its options, not a key-like word inside them', () => {
    expect(keysWith(`command="echo ${otherBlob} \\" x" ssh-ed25519 ${blob} owner\n`)?.passed).toBe(
      true,
    );
    expect(
      keysWith(`command="echo ${blob} \\" x",no-pty ssh-ed25519 ${otherBlob} stranger\n`)?.found,
    ).toHaveLength(1);
    expect(
      keysWith(`command="echo ${blob}" ssh-ed25519 ${otherBlob} stranger\n`)?.found[0],
    ).not.toBe(`root: ${fingerprint}`);
  });

  test('fails a listener held by an allowed daemon and another process', () => {
    const read = listeningWith(
      'tcp LISTEN 0 4096 0.0.0.0:80 0.0.0.0:* users:(("caddy",pid=5,fd=3),("nc",pid=6,fd=3))',
      [{ protocol: 'tcp', port: 80, process: 'caddy' }],
    );
    expect(read?.found).toEqual(['tcp 0.0.0.0:80 (caddy, nc)']);
  });

  test.each([
    [
      'tcp LISTEN 0 4096 [2001:db8::1]%eth0:443 [::]:* users:(("caddy",pid=5,fd=3))',
      443,
      '2001:db8::1',
    ],
    [
      'udp UNCONN 0 0 fe80::1%eth0:546 [::]:* users:(("systemd-network",pid=5,fd=3))',
      546,
      'fe80::1',
    ],
    ['tcp LISTEN 0 4096 *:2222 *:* users:(("sshd",pid=5,fd=3))', 2222, '*'],
    ['udp UNCONN 0 0 0.0.0.0%lo:53 0.0.0.0:* users:(("dnsd",pid=5,fd=3))', 53, '0.0.0.0'],
  ])('reads the address of %s without its brackets or interface', (line, port, address) => {
    const process = /\("([^"]+)"/u.exec(line)?.[1] ?? '';
    const protocol = line.slice(0, 3);
    expect(listeningWith(line, [{ protocol, port, process, address }])?.found).toEqual([]);
  });
});

describe('[p10] reading a verify run, round three', () => {
  const failingWith = (change: (t: Fixture) => void) => failing(edit(change));
  const listeningWith = (line: string, allowed: unknown) =>
    verdictOf(
      edit((t: Fixture) => {
        append(t, [verifyTasks.listSockets, 'stdout'], `\n${line}`);
        put(t, [verifyTasks.resolveInventory, 'results', 0, 'msg'], allowed);
      }),
    ).inventory.find((one) => one.list === 'listening');
  const listOf = (tasks: Fixture, list: string) =>
    verdictOf(tasks).inventory.find((one) => one.list === list);

  test('fails a command whose sandbox never started it, whatever it exited', () => {
    expect(
      failingWith((t) => {
        put(t, [verifyTasks.runCommands, 'results', 0], {
          ['item']: cases[8],
          rc: 1,
          stdout: '',
          stderr: 'Failed to start transient service unit: Access denied',
        });
        put(t, [verifyTasks.resolveCases, 'results', 8, 'msg'], {
          ...cases[8],
          expect: { exit: 1 },
        });
      }),
    ).toContain(
      'bast.cmd: its sandbox did not start it: Failed to start transient service unit: Access denied',
    );
  });

  test('fails a port probe whose sandbox never started it, though it says refused', () => {
    expect(
      failingWith((t) => {
        put(t, [verifyTasks.tryPorts, 'results', 0, 'stdout'], 'refused');
      }),
    ).toContain('bast.port: its sandbox did not start it: it printed nothing');
  });

  test('takes only nft saying the table is not there as absent', () => {
    const absent = caseOf(
      'bast.nft',
      { kind: 'nft', family: 'inet', table: 'puni' },
      {
        present: false,
      },
    );
    const listed = (rc: number, stderr: string) => (t: Fixture) => {
      put(t, [verifyTasks.resolveCases, 'results', 4, 'msg'], absent);
      put(t, [verifyTasks.listNft, 'results', 0], { ['item']: absent, rc, stdout: '', stderr });
    };
    expect(
      failingWith(listed(1, 'Error: No such file or directory\nlist table inet puni')),
    ).not.toContain(expect.stringMatching(/^bast\.nft/u));
    expect(
      failingWith(
        listed(
          127,
          'nft: error while loading shared libraries: libnftables.so.1: cannot open shared object file: No such file or directory',
        ),
      ),
    ).toContain(
      'bast.nft: nft could not list it: nft: error while loading shared libraries: libnftables.so.1: cannot open shared object file: No such file or directory',
    );
  });

  test('fails a case whose expect resolves to no mapping, or whose sshd settings to none', () => {
    expect(
      failingWith((t) => {
        put(t, [verifyTasks.resolveCases, 'results', 3, 'msg'], {
          id: 'bast.sshd',
          probe: { kind: 'sshd', user: 'jump' },
        });
      }),
    ).toContain('bast.sshd: its expect resolves to nothing, not a mapping');
    expect(
      failingWith((t) => {
        put(t, [verifyTasks.resolveCases, 'results', 3, 'msg'], {
          id: 'bast.sshd',
          probe: { kind: 'sshd', user: 'jump' },
          expect: { settings: {} },
        });
      }),
    ).toContain('bast.sshd: its expect.settings resolves to no setting');
  });

  test('fails a pattern that resolves to nothing, and names a failed one as the case file states it', () => {
    const stated = caseOf(
      'bast.file',
      { kind: 'file', path: '/etc/f' },
      {
        exists: true,
        matches: ['{{ pattern }}'],
      },
    );
    const fileWith = (pattern: unknown) =>
      readVerifyRun(
        node,
        runOf(
          edit((t) => {
            put(t, [verifyTasks.resolveCases, 'results', 0, 'msg'], {
              ...stated,
              expect: { exists: true, matches: [pattern] },
            });
          }),
        ),
        { ...file, cases: [stated, ...cases.slice(1)] },
        baseline,
      ).cases[0];
    expect(fileWith(null)?.reason).toBe('its expect.matches[0] resolves to nothing, not a pattern');
    expect(fileWith('')?.reason).toBe('its expect.matches[0] resolves to nothing, not a pattern');
    expect(fileWith('a-secret-key')?.reason).toBe(
      'its content does not match expect.matches[0], {{ pattern }}',
    );
  });

  test('lets only the system manager, pid 1, hold a socket beside its service', () => {
    const allowed = [{ protocol: 'tcp', port: 80, process: 'caddy' }];
    expect(
      listeningWith(
        'tcp LISTEN 0 4096 0.0.0.0:80 0.0.0.0:* users:(("caddy",pid=5,fd=3),("systemd",pid=1,fd=9))',
        allowed,
      )?.found,
    ).toEqual([]);
    expect(
      listeningWith(
        'tcp LISTEN 0 4096 0.0.0.0:80 0.0.0.0:* users:(("caddy",pid=5,fd=3),("systemd",pid=77,fd=9))',
        allowed,
      )?.found,
    ).toEqual(['tcp 0.0.0.0:80 (caddy, systemd)']);
  });

  test("allows a kernel socket on any port where an entry's port is *", () => {
    const line = 'udp UNCONN 0 0 0.0.0.0:51820 0.0.0.0:*';
    expect(listeningWith(line, [{ protocol: 'udp', port: '*', process: '' }])?.found).toEqual([]);
    expect(listeningWith(line, [{ protocol: 'udp', port: 51821, process: '' }])?.found).toEqual([
      'udp 0.0.0.0:51820 ()',
    ]);
  });

  test('allows an instance whose name holds @, and names an unallowed one without its instance', () => {
    const services = (unit: string) =>
      listOf(
        edit((t) => {
          append(
            t,
            [verifyTasks.listRunningServices, 'stdout'],
            `\n${unit} loaded active running W`,
          );
          put(
            t,
            [verifyTasks.resolveInventory, 'results', 1, 'msg'],
            ['otelcol-contrib.service', 'worker@.service'],
          );
        }),
        'services',
      );
    expect(services('worker@team@region.service')?.found).toEqual([]);
    expect(services('other@node1.example.service')?.found).toEqual(['other@….service']);
  });

  test('names a key-file line that is no key without its text', () => {
    const read = listOf(
      edit((t) => {
        put(
          t,
          [verifyTasks.readAuthorizedKeys, 'results', 0, 'content'],
          Buffer.from(`ssh-ed25519 ${blob} owner\n${fingerprint} host.example\n`).toString(
            'base64',
          ),
        );
      }),
      'authorized_keys',
    );
    expect(read?.found).toEqual(['root: a line that holds no key']);
  });

  test('fails the keys when a key file the play found was not read, or is no regular file', () => {
    const unread = listOf(
      edit((t) => {
        put(
          t,
          [verifyTasks.statAuthorizedKeys, 'results'],
          keyStats({ '/root/.ssh/authorized_keys2': { isreg: true } }),
        );
      }),
      'authorized_keys',
    );
    expect(unread).toMatchObject({
      passed: false,
      reason: 'the play reports a key file it did not read: /root/.ssh/authorized_keys2',
    });
    const fifo = listOf(
      edit((t) => {
        put(
          t,
          [verifyTasks.statAuthorizedKeys, 'results'],
          keyStats({ '/root/.ssh/authorized_keys2': { isreg: false } }),
        );
      }),
      'authorized_keys',
    );
    expect(fifo?.found).toEqual(['root: /root/.ssh/authorized_keys2 is not a regular file']);
  });

  test('fails a list whose reading task failed or printed no output', () => {
    const noOutput = edit((t) => {
      put(t, [verifyTasks.listSockets], { failed: true, rc: 1, msg: 'ss: not found' });
    });
    expect(listOf(noOutput, 'listening')).toMatchObject({
      passed: false,
      reason: 'the play reports nothing it reads',
    });
  });
});

describe('[p10] reading a verify run, round four', () => {
  const failingWith = (change: (t: Fixture) => void) => failing(edit(change));
  const listOf = (tasks: Fixture, list: string) =>
    verdictOf(tasks).inventory.find((one) => one.list === list);
  const statedFile = (expectation: Readonly<Record<string, unknown>>) =>
    caseOf('bast.file', { kind: 'file', path: '/etc/f' }, expectation);
  const fileCase = (stated: PuniVerifyCase, rendered: Readonly<Record<string, unknown>>) =>
    readVerifyRun(
      node,
      runOf(
        edit((t) => {
          put(t, [verifyTasks.resolveCases, 'results', 0, 'msg'], { ...stated, expect: rendered });
        }),
      ),
      { ...file, cases: [stated, ...cases.slice(1)] },
      baseline,
    ).cases[0];

  test('fails a pattern list a template resolved to no pattern', () => {
    const stated = statedFile({ exists: true, matches: ['{{ patterns }}'] });
    expect(fileCase(stated, { exists: true, matches: [[]] })?.reason).toBe(
      'its expect.matches resolves to no pattern',
    );
  });

  test("names a file's owner as found, never the value it was to be", () => {
    const stated = statedFile({ exists: true, owner: '{{ who }}' });
    expect(fileCase(stated, { exists: true, owner: 'ssh-ed25519 AAAAsecret' })?.reason).toBe(
      'its owner is root, not what expect.owner gives',
    );
  });

  test('fails a command whose program did not start, whatever exit it expects', () => {
    expect(
      failingWith((t) => {
        put(t, [verifyTasks.resolveCases, 'results', 8, 'msg'], {
          ...cases[8],
          expect: { exit: 127 },
        });
        put(t, [verifyTasks.runCommands, 'results', 0], {
          ['item']: cases[8],
          rc: 127,
          stdout: started,
          stderr: 'sh: 1: exec: nope: not found',
        });
      }),
    ).toContain('bast.cmd: its program did not start: it exits 127');
  });

  test('fails a package case whose listing was skipped', () => {
    expect(
      failingWith((t) => {
        put(t, [verifyTasks.resolveCases, 'results', 6, 'msg'], {
          ...cases[6],
          expect: { present: false },
        });
        put(t, [verifyTasks.listPackages], { skipped: true });
      }),
    ).toContain('bast.pkg: the play reports no result for it');
  });

  test('fails a list whose command gave loop results in place of output', () => {
    expect(
      listOf(
        edit((t) => {
          put(t, [verifyTasks.listSockets], { results: [] });
        }),
        'listening',
      ),
    ).toMatchObject({ passed: false, reason: 'the play reports nothing it reads' });
  });

  test('fails the keys when a home has no stat of its key files', () => {
    const read = listOf(
      edit((t) => {
        put(
          t,
          [verifyTasks.listAccounts, 'ansible_facts', 'getent_passwd', 'ops'],
          ['x', '1001', '1001', '', '/home/ops', '/bin/bash'],
        );
      }),
      'authorized_keys',
    );
    expect(read).toMatchObject({
      passed: false,
      reason: 'the play reports no stat of /home/ops/.ssh/authorized_keys',
    });
  });

  test('passes the keys when no key file exists, though the read loop was skipped', () => {
    const read = listOf(
      edit((t) => {
        put(t, [verifyTasks.listAccounts, 'ansible_facts', 'getent_passwd'], {
          root: ['x', '0', '0', 'root', '/root', '/bin/bash'],
        });
        put(
          t,
          [verifyTasks.statAuthorizedKeys, 'results'],
          [
            { ['item']: '/root/.ssh/authorized_keys', stat: { exists: false } },
            { ['item']: '/root/.ssh/authorized_keys2', stat: { exists: false } },
          ],
        );
        put(t, [verifyTasks.readAuthorizedKeys], { skipped: true, results: [] });
      }),
      'authorized_keys',
    );
    expect(read?.passed).toBe(true);
  });

  test('names an allowed key that a line makes a certificate authority', () => {
    const read = listOf(
      edit((t) => {
        put(
          t,
          [verifyTasks.readAuthorizedKeys, 'results', 0, 'content'],
          Buffer.from(`cert-authority ssh-ed25519 ${blob} owner\n`).toString('base64'),
        );
      }),
      'authorized_keys',
    );
    expect(read?.found).toEqual([`root: ${fingerprint} as a certificate authority`]);
  });
});

describe('[p10] reading a verify run, round five', () => {
  const listOf = (tasks: Fixture, list: string) =>
    verdictOf(tasks).inventory.find((one) => one.list === list);
  const fileCase = (stated: PuniVerifyCase, rendered: Readonly<Record<string, unknown>>) =>
    readVerifyRun(
      node,
      runOf(
        edit((t) => {
          put(t, [verifyTasks.resolveCases, 'results', 0, 'msg'], { ...stated, expect: rendered });
        }),
      ),
      { ...file, cases: [stated, ...cases.slice(1)] },
      baseline,
    ).cases[0];

  test('fails a pattern list that resolved to fewer patterns than it states', () => {
    const stated = caseOf(
      'bast.file',
      { kind: 'file', path: '/etc/f' },
      {
        exists: true,
        matches: ['^Match', '{{ more }}'],
      },
    );
    expect(fileCase(stated, { exists: true, matches: ['^Match', []] })?.reason).toBe(
      'its expect.matches resolves to fewer patterns than it states',
    );
  });

  test('fails a file case whose stat says neither that it exists nor that it does not', () => {
    expect(
      failing(
        edit((t) => {
          put(t, [verifyTasks.statFiles, 'results', 1, 'stat'], {});
        }),
      ),
    ).toContain('bast.gone: the play reports no result for it');
  });

  test('fails the users and keys when the accounts facts hold no accounts', () => {
    const tasks = edit((t) => {
      put(t, [verifyTasks.listAccounts], { ansible_facts: {} });
    });
    expect(listOf(tasks, 'users')?.reason).toBe('the play reports nothing it reads');
    expect(listOf(tasks, 'authorized_keys')?.reason).toBe('the play reports no keys read');
  });

  test('counts an account with an empty shell as a login with /bin/sh', () => {
    const read = listOf(
      edit((t) => {
        put(
          t,
          [verifyTasks.listAccounts, 'ansible_facts', 'getent_passwd', 'svc'],
          ['x', '200', '200', '', '/var/lib/svc', ''],
        );
      }),
      'users',
    );
    expect(read?.found).toEqual(['svc']);
  });

  test('takes cert-authority only as an option, not as text a quoted option holds', () => {
    const keys = (line: string) =>
      listOf(
        edit((t) => {
          put(
            t,
            [verifyTasks.readAuthorizedKeys, 'results', 0, 'content'],
            Buffer.from(`${line}\n`).toString('base64'),
          );
        }),
        'authorized_keys',
      );
    expect(keys(`command="echo ,cert-authority," ssh-ed25519 ${blob} owner`)?.passed).toBe(true);
    expect(keys(`no-pty,cert-authority ssh-ed25519 ${blob} owner`)?.found).toEqual([
      `root: ${fingerprint} as a certificate authority`,
    ]);
  });

  test('names a program that did not start without what it printed', () => {
    expect(
      failing(
        edit((t) => {
          put(t, [verifyTasks.runCommands, 'results', 0], {
            ['item']: cases[8],
            rc: 127,
            stdout: started,
            stderr: 'sh: 1: exec: ssh-ed25519: not found',
          });
        }),
      ),
    ).toContain('bast.cmd: its program did not start: it exits 127');
  });
});

describe('[p10] the baseline', () => {
  test('reads the image and its lists', () => {
    expect(readBaseline('b.json', JSON.stringify(baseline))).toEqual(baseline);
  });

  test('refuses a baseline with a list left out, naming it', () => {
    const rest = Object.fromEntries(Object.entries(baseline).filter(([key]) => key !== 'packages'));
    throwsSaying(() => readBaseline('b.json', JSON.stringify(rest)), 'b.json: packages');
  });
});
