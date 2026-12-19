import {
  argument,
  choice,
  command,
  constant,
  message,
  multiple,
  object,
  option,
  optional,
  or,
  string,
  withDefault,
} from '@optique/core';
import { describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { puniExitCodes } from './exit-codes';
import type { PuniCliProgram } from './program';
import { readInvocation } from './run-parser';

const runParser = object({
  action: constant('run'),
  state: option('--state', string({ metavar: 'FILE' }), {
    description: message`Create the run's state file at this path.`,
  }),
  input: multiple(
    option('--input', string({ metavar: 'NAME=VALUE' }), {
      description: message`Give the workflow the input NAME.`,
    }),
  ),
  sandbox: optional(
    option('--sandbox', choice(['worktree', 'workspace'] as const, { metavar: 'KIND' }), {
      description: message`Where the run's tasks work.`,
    }),
  ),
  size: withDefault(
    option('--size', choice(['small', 'normal'] as const), {
      description: message`The size of the plan.`,
    }),
    'normal' as const,
  ),
  name: argument(string({ metavar: 'NAME' }), { description: message`The workflow to run.` }),
});

const program: PuniCliProgram<unknown> = {
  parser: or(
    command(
      'flow',
      object({
        group: constant('flow'),
        request: or(
          command('run', runParser, { brief: message`Start a run of a workflow.` }),
          command('list', object({ action: constant('list') }), {
            brief: message`List the workflows.`,
          }),
        ),
      }),
      { aliases: ['f'], brief: message`Run workflows.` },
    ),
    command('other', object({ group: constant('other') }), { brief: message`Something else.` }),
  ),
  name: 'demo',
  version: '1.2.3',
  description: 'a demo of help pages.',
  rootCommandNoun: 'role',
};

const terminal = { isTty: true, columns: 100, env: {} };

/** Keeps a code with its label in the exit-code line. */
const noBreakSpace = String.fromCharCode(0xa0);

/** Colour codes, taken out to read what a terminal shows. */
const colorCodes = new RegExp(`${String.fromCharCode(0x1b)}\\[\\d+m`, 'gu');

function help(args: readonly string[], display = { isTty: false, env: {} }): string {
  let printed = '';
  readInvocation(
    program,
    args,
    (text) => {
      printed += text;
    },
    display,
  );
  return printed;
}

describe('[p20] a help page', () => {
  test('a leaf page shows its own usage line and every option with its description, default and choices', () => {
    const page = help(['flow', 'run', '--help'], terminal);
    expect(page).toStartWith(`${String.fromCharCode(0x1b)}[1mdemo flow run`);
    const shown = page.replaceAll(colorCodes, '');
    expect(shown).toContain('\nUsage\n  demo flow run --state FILE NAME [options]\n');
    expect(shown).not.toContain('list');
    expect(shown).toMatch(
      /^ {2}--state FILE +Create the run's state file at this path\. Required\.$/mu,
    );
    expect(shown).toMatch(
      /^ {2}--input NAME=VALUE +Give the workflow the input NAME\. Repeatable\.$/mu,
    );
    expect(shown).toMatch(
      /^ {2}--sandbox KIND +Where the run's tasks work\. One of: worktree, workspace\.$/mu,
    );
    expect(shown).toMatch(
      /^ {2}--size TYPE +The size of the plan\. Default: normal\. One of: small, normal\.$/mu,
    );
    expect(shown).toMatch(/^ {2}NAME +The workflow to run\.$/mu);
    expect(shown).toContain(`Exit codes: 0${noBreakSpace}done · 1${noBreakSpace}failed`);
    expect(shown).toContain('All: demo help exit-codes');
  });

  test('the compact view prints one line per entry with no colour codes', () => {
    expect(help(['flow', 'run', '--help'])).toBe(
      [
        'usage: demo flow run --state FILE NAME [options]',
        'Start a run of a workflow.',
        'NAME  The workflow to run.',
        "--state FILE  Create the run's state file at this path. (required)",
        '--input NAME=VALUE  Give the workflow the input NAME. (repeatable)',
        "--sandbox KIND  Where the run's tasks work. (one of: worktree|workspace)",
        '--size TYPE  The size of the plan. (default: normal; one of: small|normal)',
        'global: --help, --help-format pretty|compact, --version',
        `exit: ${Object.values(puniExitCodes)
          .map(
            ({ code, short }) =>
              `${String(code)}${noBreakSpace}${short.replaceAll(' ', noBreakSpace)}`,
          )
          .join(', ')} (demo help exit-codes)`,
        '',
      ].join('\n'),
    );
  });

  test('a page with subcommands lists only the commands one level down with their aliases', () => {
    const root = help([]);
    expect(root).toStartWith('usage: demo ROLE COMMAND [options]\na demo of help pages.\nroles:\n');
    expect(root).toContain('\n  flow (f)  Run workflows.\n  other  Something else.\n');
    expect(root).not.toContain('--state');
    const group = help(['f', '--help'], terminal).replaceAll(colorCodes, '');
    expect(group).toStartWith('demo flow — Run workflows.   Alias: f\n');
    expect(group).toContain(
      '\nCommands\n  run   Start a run of a workflow.\n  list  List the workflows.\n',
    );
    expect(group).not.toContain('--state');
  });

  test('help asked of an unknown command is refused naming the page it is missing from', () => {
    throws(() => help(['flow', 'nope', '--help']), {
      message: 'demo flow has no command nope; run demo flow --help',
    });
  });

  test('--help-format stands anywhere before --, and a parsed command carries it', () => {
    expect(help(['--help-format', 'pretty', 'flow', '--help'])).toStartWith('demo flow — ');
    expect(help(['flow', '--help', '--help-format=compact'], terminal)).toStartWith('usage: ');
    expect(readInvocation(program, ['other', '--help-format', 'pretty'], () => undefined)).toEqual({
      kind: 'command',
      command: { group: 'other' },
      helpFormat: 'pretty',
    });
  });

  test('help exit-codes prints every code with what it means', () => {
    const page = help(['help', 'exit-codes']);
    for (const { code, means } of Object.values(puniExitCodes)) {
      expect(page).toContain(`\n  ${String(code)}  ${means}\n`);
    }
  });
});
