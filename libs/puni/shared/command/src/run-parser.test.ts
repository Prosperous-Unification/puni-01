import { command, constant, message, object, or } from '@optique/core';
import { describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { listCommands } from './command-catalog';
import { PuniCommandTreeInvalid, PuniUsageRefused } from './failures';
import type { PuniCliProgram } from './program';
import { printHelp, readInvocation } from './run-parser';

const program: PuniCliProgram<{ readonly action: 'one' } | { readonly action: 'two' }> = {
  parser: or(
    command('one', object({ action: constant('one') }), { brief: message`The first.` }),
    command('two', object({ action: constant('two') }), { brief: message`The second.` }),
  ),
  name: 'demo',
  version: '1.2.3',
};

function collect(run: (stdout: (text: string) => void) => unknown): string {
  let printed = '';
  run((text) => {
    printed += text;
  });
  return printed;
}

describe('[p10] [smoke] readInvocation', () => {
  test('an action is a command', () => {
    expect(readInvocation(program, ['two'], () => undefined)).toEqual({
      kind: 'command',
      command: { action: 'two' },
    });
  });

  test('the version and help are printed, and no arguments mean help', () => {
    expect(collect((stdout) => readInvocation(program, ['--version'], stdout))).toBe('1.2.3');
    const help = collect((stdout) => readInvocation(program, [], stdout));
    expect(help).toBe(collect((stdout) => readInvocation(program, ['--help'], stdout)));
    expect(help).toStartWith('usage: demo COMMAND [options]\n');
  });

  test('a refused line is UsageRefused with a one-line reason and prints nothing', () => {
    let printed = '';
    let refusal: unknown;
    try {
      readInvocation(program, ['three'], (text) => {
        printed += text;
      });
    } catch (caught) {
      refusal = caught;
    }
    expect(refusal).toBeInstanceOf(PuniUsageRefused);
    expect(refusal).toMatchObject({
      _tag: 'puni/shared-command/UsageRefused',
      message: 'Unexpected option or subcommand: `three`.',
    });
    expect(printed).toBe('');
  });
});

describe('[p20] printHelp', () => {
  test('prints what --help prints for the path', () => {
    expect(
      collect((stdout) => {
        printHelp(program, ['one'], stdout);
      }),
    ).toBe(collect((stdout) => readInvocation(program, ['one', '--help'], stdout)));
  });
});

describe('[p20] listCommands', () => {
  test('a command without a brief is CommandTreeInvalid naming it', () => {
    const briefless: PuniCliProgram<{ readonly action: 'one' } | { readonly action: 'two' }> = {
      ...program,
      parser: or(
        command('one', object({ action: constant('one') }), { brief: message`The first.` }),
        command('two', object({ action: constant('two') })),
      ),
    };
    throws(
      () => listCommands(briefless),
      (caught) => {
        expect(caught).toBeInstanceOf(PuniCommandTreeInvalid);
        expect(caught).toMatchObject({ message: 'demo two has no brief' });
        return true;
      },
    );
  });

  test('walks the tree by canonical path, with each brief', () => {
    expect(listCommands(program)).toEqual([
      { path: 'demo one', brief: 'The first.' },
      { path: 'demo two', brief: 'The second.' },
    ]);
  });
});
