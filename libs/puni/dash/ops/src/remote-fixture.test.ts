import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { type PuniFixtureDockerAnswer, startRemoteFixture } from './remote-fixture.test-host';

const answered = (exitCode: number, stderr = ''): PuniFixtureDockerAnswer => ({
  exitCode,
  stdout: '',
  stderr,
});

describe('[p20] the remote fixture', () => {
  test('a Docker that refuses a privileged container is an error naming that need, and nothing is left', async () => {
    const asked: string[][] = [];
    const runDocker = (args: readonly string[]) => {
      asked.push([...args]);
      if (args[0] === 'run') {
        return Promise.resolve(
          answered(125, 'privileged mode is incompatible with user namespaces'),
        );
      }
      return Promise.resolve(answered(args[1] === 'inspect' ? 1 : 0));
    };
    await rejects(startRemoteFixture({ runDocker }), {
      message:
        'the remote fixture needs a Docker that runs privileged containers, for Docker-in-Docker, and this Docker refused a privileged container: privileged mode is incompatible with user namespaces',
    });
    const commands = asked.map((args) => args.slice(0, 2).join(' '));
    expect(commands).toContain('rm --force');
    expect(commands).toContain('image rm');
    expect(commands.some((command) => command.startsWith('create'))).toBe(false);
  });
});
