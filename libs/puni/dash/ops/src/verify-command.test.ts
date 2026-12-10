import { describe, expect, test } from 'bun:test';
import type { PuniOpsVerifyOutcome } from './contract';
import { opsVerifyCommandBinding, withoutAddresses } from './verify.command';

// Built at run time: a committed file holds documentation addresses alone.
const privateV4 = ['10', '9', '8', '7'].join('.');
const publicV6 = ['2a01', '4f8', 'c0c', '1::5'].join(':');

describe('[p10] what verify prints', () => {
  test('holds no address a real node could have, as written or escaped in a pattern', () => {
    expect(withoutAddresses(`tcp ${privateV4}:4317 (otelcol-contrib)`)).toBe(
      'tcp <address>:4317 (otelcol-contrib)',
    );
    expect(withoutAddresses(`permitopen="${privateV4.replaceAll('.', '\\.')}:22"`)).toBe(
      'permitopen="<address>:22"',
    );
    expect(withoutAddresses(`from [${publicV6}]:22`)).toBe('from [<address>]:22');
  });

  test('keeps loopback, any and documentation addresses, escaped or not', () => {
    for (const kept of [
      '127.0.0.1',
      '0.0.0.0',
      '192.0.2.15',
      '198\\.51\\.100\\.2',
      '::1',
      '2001:db8::5',
    ]) {
      expect(withoutAddresses(`at ${kept} now`)).toBe(`at ${kept} now`);
    }
  });
});

describe('[p10] what verify prints as JSON', () => {
  test('holds no address a real node could have, escaped in a pattern or not', () => {
    const escaped = privateV4.replaceAll('.', '\\.');
    const outcome: PuniOpsVerifyOutcome = {
      node: 'm9bast1',
      justRight: false,
      preview: { changed: [], upkeep: [], log: '/cache/preview.log' },
      cases: [
        {
          id: 'bast.jump.keys',
          leaf: '040.10',
          claim: 'Each jump key may only forward.',
          passed: false,
          reason: `its content does not match ^permitopen="${escaped}:22"`,
        },
      ],
      inventory: [
        { list: 'listening', passed: false, found: [`tcp ${privateV4}:80 (nc)`], reason: 'x' },
      ],
      scenarios: [{ path: 'tests/bast/jump.ts', leaf: '040.10', claim: 'The jump key forwards.' }],
      log: '/cache/verify.log',
    };
    let printed = '';
    const io = { cwd: '/', stdout: (text: string) => (printed += text), stderr: () => undefined };
    opsVerifyCommandBinding.print(outcome, io, {
      kind: 'dash ops node verify',
      node: 'm9bast1',
      inventory: 'records',
      json: true,
    });
    const plain = JSON.stringify(JSON.parse(printed)).replaceAll('\\', '');
    expect(plain).not.toContain(privateV4);
    expect(plain).toContain('<address>:22');
  });
});

describe('[p10] what verify says of a scenario', () => {
  test('says how to run it', () => {
    let printed = '';
    const io = { cwd: '/', stdout: (text: string) => (printed += text), stderr: () => undefined };
    opsVerifyCommandBinding.print(
      {
        node: 't1bast1',
        justRight: true,
        preview: { changed: [], upkeep: [], log: 'p' },
        cases: [],
        inventory: [],
        scenarios: [{ path: 'tests/bast/jump.ts', leaf: '040.10', claim: 'c' }],
        log: 'v',
      },
      io,
      { kind: 'dash ops node verify', node: 't1bast1', inventory: 'test-vms', json: false },
    );
    expect(printed).toContain(
      'note  scenario tests/bast/jump.ts (040.10) is not a probe; puni dash ops vm test runs it on a test VM',
    );
  });
});

describe('[p10] what verify says of the preview', () => {
  test('says the preview changes nothing but upkeep when it reports upkeep', () => {
    let printed = '';
    const io = { cwd: '/', stdout: (text: string) => (printed += text), stderr: () => undefined };
    opsVerifyCommandBinding.print(
      {
        node: 't1bast1',
        justRight: true,
        preview: { changed: [], upkeep: ['base : refresh'], log: 'p' },
        cases: [],
        inventory: [],
        scenarios: [],
        log: 'v',
      },
      io,
      { kind: 'dash ops node verify', node: 't1bast1', inventory: 'test-vms', json: false },
    );
    expect(printed).toContain('ok    preview: the play would change nothing but upkeep\n');
    expect(printed).toContain(
      't1bast1 is configured just right: 0 cases and 0 lists pass, and the preview changes nothing but upkeep\n',
    );
  });
});

describe('[p10] what verify prints of a unit name', () => {
  test('holds no address written right after an underscore or a dot', () => {
    expect(withoutAddresses(`worker_${privateV4}.service`)).toBe('worker_<address>.service');
    expect(withoutAddresses(`worker.${privateV4}.service`)).toBe('worker.<address>.service');
    expect(withoutAddresses(`worker_${publicV6}.service`)).toBe('worker_<address>.service');
  });
});
