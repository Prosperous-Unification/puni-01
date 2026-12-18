import { parse } from '@optique/core';
import { describe, expect, test } from 'bun:test';
import { opsParser } from './group';

describe('[p20] the services status, env and run command lines', () => {
  test.each([
    ['services status', { kind: 'dash ops services status', target: undefined }],
    ['services status --target local', { kind: 'dash ops services status', target: 'local' }],
    ['services env', { kind: 'dash ops services env', target: undefined }],
    ['services env --target local', { kind: 'dash ops services env', target: 'local' }],
    [
      'services run -- bun run gate:integration',
      {
        kind: 'dash ops services run',
        target: undefined,
        command: ['bun', 'run', 'gate:integration'],
      },
    ],
    [
      'services run --target local -- bun test --bail',
      { kind: 'dash ops services run', target: 'local', command: ['bun', 'test', '--bail'] },
    ],
  ] as const)('%s parses into its request', (line, request) => {
    expect(parse(opsParser, line.split(' '))).toEqual({ success: true, value: request });
  });

  test("run keeps a --target after -- as the command's own word", () => {
    expect(parse(opsParser, ['services', 'run', '--', 'tool', '--target', 'x'])).toEqual({
      success: true,
      value: {
        kind: 'dash ops services run',
        target: undefined,
        command: ['tool', '--target', 'x'],
      },
    });
  });

  test.each(['status stray', 'env stray', 'status --bogus'])('services %s is refused', (rest) => {
    expect(parse(opsParser, ['services', ...rest.split(' ')]).success).toBe(false);
  });
});
