import assert from 'node:assert/strict';
import { describe, expect, test } from 'bun:test';
import { describeCause } from '@puni-monorepo/shared-failures';
import { readCaseFile } from './verify-cases';

/** Passes when what `run` throws says `said`. */
const throwsSaying = (run: () => unknown, said: string) => {
  assert.throws(run, (cause: unknown) => cause instanceof Error && cause.message.includes(said));
};

const inventory = `roles: { bastion: [bast] }
inventory:
  listening:
    - { protocol: tcp, port: 22, process: sshd }
  services: [ssh.service]
  users: [root]
  authorized_keys: { root: '{{ verify_root_keys }}' }
  nft_tables: [inet puni]
  packages: ['{{ base_packages }}']
`;

const oneCase = (fields: string) => `cases:
  - id: bast.ssh.key-only
    leaf: '040.2'
    claim: SSH takes keys only.
${fields}
${inventory}`;

const read = (text: string) => readCaseFile('tests/bast/cases.yml', text, 'bast');

const sshd = `    probe: { kind: sshd, user: root }
    expect: { settings: { passwordauthentication: 'no' } }`;

describe('[p10] a case file', () => {
  test("reads a listener the kernel holds, with no process, and a '*' list of key mappings", () => {
    const file = read(
      oneCase(sshd)
        .replace(
          '    - { protocol: tcp, port: 22, process: sshd }',
          "    - { protocol: tcp, port: 22, process: sshd }\n    - { protocol: udp, port: 8472, process: '' }",
        )
        .replace(
          "authorized_keys: { root: '{{ verify_root_keys }}' }",
          "authorized_keys: { root: '{{ verify_root_keys }}', '*': ['{{ operator_keys }}'] }",
        ),
    );
    expect(file.inventory.listening[1]).toEqual({ protocol: 'udp', port: 8472, process: '' });
    expect(file.inventory.authorizedKeys['*']).toEqual(['{{ operator_keys }}']);
  });

  test("reads a listener on any port, '*'", () => {
    const file = read(
      oneCase(sshd).replace(
        '    - { protocol: tcp, port: 22, process: sshd }',
        "    - { protocol: udp, port: '*', process: '' }",
      ),
    );
    expect(file.inventory.listening[0]).toEqual({ protocol: 'udp', port: '*', process: '' });
  });

  test('reads a case, its inventory and its scenarios', () => {
    const file = read(
      `${oneCase(`${sshd}\n    break: rm /etc/ssh/sshd_config.d/10-puni.conf`)}scenarios:
  - { path: tests/bast/guard.ts, leaf: '040.4', claim: A change that locks out is reverted., args: ['{{ vm }}'] }
  - { path: tests/bast/by-hand.sh, leaf: '040.4', claim: Read by a person., manual: It kills the controller. }
prepare: tests/bast/prepare.ts
`,
    );
    expect(file.cases).toEqual([
      {
        id: 'bast.ssh.key-only',
        leaf: '040.2',
        claim: 'SSH takes keys only.',
        probe: { kind: 'sshd', user: 'root' },
        expect: { settings: { passwordauthentication: 'no' } },
        break: 'rm /etc/ssh/sshd_config.d/10-puni.conf',
      },
    ]);
    expect(file.inventory.packages).toEqual(['{{ base_packages }}']);
    expect(file.inventory.authorizedKeys).toEqual({ root: ['{{ verify_root_keys }}'] });
    expect(file.scenarios).toEqual([
      {
        path: 'tests/bast/guard.ts',
        leaf: '040.4',
        claim: 'A change that locks out is reverted.',
        args: ['{{ vm }}'],
      },
      {
        path: 'tests/bast/by-hand.sh',
        leaf: '040.4',
        claim: 'Read by a person.',
        manual: 'It kills the controller.',
      },
    ]);
    expect(file.prepare).toBe('tests/bast/prepare.ts');
  });

  test.each<[string, string, string]>([
    [
      'a case with a break and a reason for none',
      oneCase(`${sshd}\n    break: 'true'\n    no_break: Never.`),
      'cases[0] has a break and says why it has none (no_break); keep one',
    ],
    [
      'a scenario that says neither how it runs nor why a person runs it',
      `${oneCase(sshd)}scenarios:\n  - { path: tests/bast/a.sh, leaf: '040.4', claim: A. }\n`,
      'scenarios[0] says neither, or both, how puni dash ops vm test runs it (args) and why a person does (manual)',
    ],
    [
      'a scenario argument that is not a name',
      `${oneCase(sshd)}scenarios:\n  - { path: tests/bast/a.sh, leaf: '040.4', claim: A., args: ['{{ vm | upper }}'] }\n`,
      'scenarios[0].args[0] is {{ vm | upper }}; expected {{ NAME }} or {{ NAME[N] }}',
    ],
  ])('refuses %s', (_, text, said) => {
    throwsSaying(() => read(text), said);
  });

  test('refuses a prepare script in the common file, which no single type runs', () => {
    throwsSaying(
      () =>
        readCaseFile(
          'tests/common/cases.yml',
          `${oneCase(sshd).replace('bast.', 'common.')}prepare: tests/common/p.sh\n`,
          'common',
        ),
      "prepare is a type's own: the common file holds none",
    );
  });

  test("reads a type's own test VM size, and none where the file gives none", () => {
    const sized = read(`${oneCase(sshd)}vm: { memory_gib: 8, processors: 4, disk_gib: 40 }\n`);
    expect(sized.vm).toEqual({ memoryGiB: 8, processors: 4, diskGiB: 40 });
    expect(read(oneCase(sshd)).vm).toBeUndefined();
  });

  test.each<[string, string]>([
    ['vm: { memory_gib: 8, processors: 4 }', 'vm.disk_gib is missing'],
    [
      'vm: { memory_gib: 0.5, processors: 4, disk_gib: 40 }',
      'vm.memory_gib is 0.5; expected a whole number above 0',
    ],
    ['vm: { memory_gib: 8, processors: 4, disk_gib: 40, swap_gib: 2 }', 'swap_gib'],
  ])('refuses a test VM size %s', (vm, said) => {
    throwsSaying(() => read(`${oneCase(sshd)}${vm}\n`), said);
  });

  test('refuses a test VM size in the common file, which no single type runs', () => {
    throwsSaying(
      () =>
        readCaseFile(
          'tests/common/cases.yml',
          `${oneCase(sshd).replace('bast.', 'common.')}vm: { memory_gib: 8, processors: 4, disk_gib: 40 }\n`,
          'common',
        ),
      "vm is a type's own: the common file holds none",
    );
  });

  test('takes a leaf of the proxy plan by its prefix', () => {
    const file = read(oneCase(sshd).replace("'040.2'", "'proxy:5.1'"));
    expect(file.cases[0]?.leaf).toBe('proxy:5.1');
  });

  test.each([
    ['a case with no leaf', oneCase(sshd).replace("    leaf: '040.2'\n", ''), 'cases[0].leaf'],
    ['a leaf that is no plan leaf', oneCase(sshd).replace("'040.2'", 'soon'), 'cases[0].leaf'],
    [
      'a case with no claim',
      oneCase(sshd).replace('    claim: SSH takes keys only.\n', ''),
      'cases[0].claim',
    ],
    ['an id of another type', oneCase(sshd).replace('bast.ssh', 'plat.ssh'), 'cases[0].id'],
    [
      'a probe of an unknown kind',
      oneCase(sshd).replace('kind: sshd', 'kind: ping'),
      'cases[0].probe.kind',
    ],
    [
      'a probe missing what it reads',
      oneCase(sshd).replace(', user: root', ''),
      'cases[0].probe.user',
    ],
    [
      'an expectation of another kind',
      oneCase(sshd).replace("{ settings: { passwordauthentication: 'no' } }", '{ present: true }'),
      'cases[0].expect',
    ],
    ['an empty break', oneCase(`${sshd}\n    break: ''`), 'cases[0].break'],
    ['an unknown key on a case', oneCase(`${sshd}\n    note: hi`), 'cases[0]'],
    [
      'two cases with one id',
      oneCase(sshd).replace(
        'roles:',
        `  - id: bast.ssh.key-only\n    leaf: '040.2'\n    claim: Again.\n${sshd}\nroles:`,
      ),
      'cases[1].id',
    ],
    ['no roles', oneCase(sshd).replace('roles: { bastion: [bast] }\n', ''), 'roles is missing'],
    [
      'a role naming no case',
      oneCase(sshd).replace('[bast]', '[bast, plat.k3s]'),
      'roles.bastion names plat.k3s, which is no case',
    ],
    [
      'a case no role names',
      oneCase(sshd).replace('[bast]', '[bast.ssh.other]'),
      'roles.bastion names bast.ssh.other',
    ],
    [
      'a case no role covers',
      oneCase(sshd)
        .replace(
          'roles:',
          `  - id: bast.jump.account\n    leaf: '040.2'\n    claim: Again.\n${sshd}\nroles:`,
        )
        .replace('[bast]', '[bast.ssh]'),
      'roles names no role for bast.jump.account',
    ],
    [
      'break_alone without a break',
      oneCase(`${sshd}\n    no_break: why\n    break_alone: it cuts SSH`),
      'cases[0].break_alone says why a break runs alone, and the case has no break',
    ],
    [
      'break_alone true, which says no reason',
      oneCase(`${sshd}\n    break: x\n    break_alone: true`),
      'cases[0].break_alone is true; expected text',
    ],
    ['no inventory', oneCase(sshd).replace(/inventory:[\s\S]*$/u, ''), 'inventory'],
    [
      'an inventory list left out',
      oneCase(sshd).replace('  nft_tables: [inet puni]\n', ''),
      'inventory.nft_tables',
    ],
    [
      'a listener with an unknown protocol',
      oneCase(sshd).replace('protocol: tcp', 'protocol: sctp'),
      'inventory.listening[0].protocol',
    ],
    [
      'a file mode that is not octal',
      oneCase(`    probe: { kind: file, path: /etc/x }
    expect: { exists: true, mode: '644' }`),
      'cases[0].expect.mode',
    ],
    [
      'an absent file with a mode',
      oneCase(`    probe: { kind: file, path: /etc/x }
    expect: { exists: false, mode: '0644' }`),
      'cases[0].expect',
    ],
    [
      'a pattern that is no regular expression',
      oneCase(`    probe: { kind: nft, family: inet, table: puni }
    expect: { present: true, matches: ['(unclosed'] }`),
      'cases[0].expect.matches[0]',
    ],
    [
      'a port out of range',
      oneCase(`    probe: { kind: port, address: 127.0.0.1, port: 70000 }
    expect: { reached: false }`),
      'cases[0].probe.port',
    ],
    [
      'a command with no argv',
      oneCase(`    probe: { kind: command, argv: [] }
    expect: { exit: 0 }`),
      'cases[0].probe.argv',
    ],
    [
      'a scenario with no path',
      `${oneCase(sshd)}scenarios:\n  - { leaf: '040.4', claim: x }\n`,
      'scenarios[0].path',
    ],
    ['YAML that does not parse', 'cases: [\n', 'is not valid YAML'],
  ])('refuses %s, naming the field', (_, text, field) => {
    throwsSaying(() => read(text), field);
  });

  test('names the file it refuses', () => {
    throwsSaying(() => read(`cases: 3\n${inventory}`), 'tests/bast/cases.yml: cases');
  });

  test('reads a flag given as a template, for the verify play to fill', () => {
    const file = read(
      oneCase(`    probe: { kind: service, unit: wg-quick@wg0.service }
    expect: { active: '{{ agent_host_tunnel_up }}', enabled: false }`),
    );
    expect(file.cases[0]?.expect).toEqual({ active: '{{ agent_host_tunnel_up }}', enabled: false });
  });

  test.each([
    ["{ kind: nft, family: 'inet; flush ruleset', table: puni }", 'probe.family'],
    ["{ kind: nft, family: '{{ family }}', table: puni }", 'probe.family'],
    ["{ kind: nft, family: inet, table: '{{ table }}' }", 'probe.table'],
    ["{ kind: nft, family: inet, table: 'puni; flush ruleset' }", 'probe.table'],
  ])('refuses an nft probe %s, naming %s', (probe, field) => {
    throwsSaying(
      () => read(oneCase(`    probe: ${probe}\n    expect: { present: true }`)),
      `cases[0].${field}`,
    );
  });

  test('reads an nft probe of a named family and a plain table name', () => {
    const file = read(
      oneCase(
        `    probe: { kind: nft, family: inet, table: puni-platform-host }\n    expect: { present: true }`,
      ),
    );
    expect(file.cases[0]?.probe).toEqual({
      kind: 'nft',
      family: 'inet',
      table: 'puni-platform-host',
    });
  });

  test('refuses a file with no cases', () => {
    throwsSaying(() => read(`cases: []\n${inventory}`), 'cases is empty');
  });
});

test('[p20] a case may name a leaf of the delivery plan', () => {
  const refusalOf = (leaf: string) => {
    try {
      read(oneCase(sshd).replace("'040.2'", `'${leaf}'`));
      return undefined;
    } catch (cause) {
      return describeCause(cause);
    }
  };
  expect(refusalOf('delivery:020.1')).toBeUndefined();
  for (const leaf of ['deploy:020.1', 'delivery:', 'delivery:soon', 'delivery:proxy:5.1']) {
    expect(refusalOf(leaf)).toContain(`cases[0].leaf is ${leaf}; expected the plan leaf`);
  }
});
