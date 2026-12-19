import { constant, getDocPageSync, message, object, or } from '@optique/core';
import { describe, expect, test } from 'bun:test';
import { describedCommand, readExamples } from './described-command';
import type { PuniCliProgram } from './program';
import { readInvocation } from './run-parser';

const examples = [
  { line: 'demo build --fast', says: 'Build without the slow checks.' },
  { line: 'demo build', says: 'Build everything.' },
];

const program: PuniCliProgram<unknown> = {
  parser: or(
    describedCommand('build', object({ action: constant('build') }), {
      brief: message`Build the demo.`,
      description: message`Builds every part of the demo, then checks it.`,
      examples,
      aliases: ['b'],
    }),
    describedCommand('clean', object({ action: constant('clean') }), {
      brief: message`Remove what build made.`,
    }),
  ),
  name: 'demo',
  version: '1.0.0',
};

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

describe('[p20] describedCommand', () => {
  test('its examples come back from the help page as they were given', () => {
    expect(readExamples(getDocPageSync(program.parser, ['build'])?.footer)).toEqual(examples);
    expect(readExamples(getDocPageSync(program.parser, ['clean'])?.footer)).toEqual([]);
  });

  test('examples print under Examples in the pretty view and as one line in the compact view', () => {
    const pretty = help(['build', '--help'], { isTty: true, env: { NO_COLOR: '1' } });
    expect(pretty).toContain('\n  Builds every part of the demo, then checks it.\n');
    expect(pretty).toContain(
      '\nExamples\n  $ demo build --fast\n      Build without the slow checks.\n  $ demo build\n      Build everything.\n',
    );
    const compact = help(['b', '--help']);
    expect(compact).toContain('Build the demo. Builds every part of the demo, then checks it.\n');
    expect(compact).toContain('\ne.g. demo build --fast | demo build\n');
  });
});
