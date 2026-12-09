import assert from 'node:assert/strict';
import { describe, expect, test } from 'bun:test';
import { readCaseFile } from './verify-cases';

/** Passes when what `run` throws says `said`. */
const throwsSaying = (run: () => unknown, said: string) => {
  assert.throws(run, (cause: unknown) => cause instanceof Error && cause.message.includes(said));
};

const inventory = `inventory:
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
  - { path: tests/bast/guard.sh, leaf: '040.4', claim: A change that locks out is reverted. }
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
        path: 'tests/bast/guard.sh',
        leaf: '040.4',
        claim: 'A change that locks out is reverted.',
      },
    ]);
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
        'inventory:',
        `  - id: bast.ssh.key-only\n    leaf: '040.2'\n    claim: Again.\n${sshd}\ninventory:`,
      ),
      'cases[1].id',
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
