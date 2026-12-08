import { describe, expect, test } from 'bun:test';
import type { PuniFileSystem, PuniProcessRunner } from '@puni-monorepo/shared-ports';
import type { PuniConvergeNode } from '@puni-monorepo/shared-converge';
import { createMachinePins } from './machine-pins.resource';

type Ran = ReturnType<PuniProcessRunner['run']>;

/** Pins `node` where `ssh -G` names /h/known_hosts and /h/gone, of which only the first exists. */
const pinWith = (keygen: Ran, node: Partial<PuniConvergeNode> = {}) => {
  const ran: string[] = [];
  const pins = createMachinePins({
    processRunner: {
      run: (argv: readonly string[]) => {
        ran.push(argv.join(' '));
        return keygen;
      },
    } as unknown as PuniProcessRunner,
    fileSystem: {
      exists: (path: string) => path === '/h/known_hosts',
    } as unknown as PuniFileSystem,
    testVms: { directory: () => '/vms' },
    sshSettings: () =>
      'user ops\nhostname 192.0.2.4\nport 2222\nuserknownhostsfile /h/known_hosts /h/gone\n',
  });
  const pinned = pins.machineOf(
    {
      ...{ name: 'm1bast1', type: 'bast', isTestMachine: false, released: true },
      ...{ ssh: 'm1bast1', address: '192.0.2.4' },
      ...node,
    },
    'records',
  );
  return { ran, pinned };
};
const exited = (exitCode: number, stdout = '', stderr = ''): Ran => ({
  kind: 'exited',
  exitCode,
  stdout,
  stderr,
});

describe('[p10] machine pins', () => {
  test('pins every key the existing known hosts hold, skipping a file that is not there', () => {
    const { ran, pinned } = pinWith(exited(0, '[192.0.2.4]:2222 ssh-ed25519 AAAAnode\n'));
    expect(ran).toEqual(['ssh-keygen -F [192.0.2.4]:2222 -f /h/known_hosts']);
    expect(pinned).toMatchObject({
      machine: { address: '192.0.2.4', port: 2222, knownHosts: ['ssh-ed25519 AAAAnode'] },
    });
  });

  test('no match names how to read the key, with its port', () => {
    expect(pinWith(exited(1)).pinned).toEqual({
      refused:
        'your known hosts (/h/known_hosts, /h/gone) hold no host key for [192.0.2.4]:2222, where the SSH alias m1bast1 leads; read it with ssh-keyscan -p 2222 192.0.2.4, check it out of band, and add it',
    });
  });

  test('an ssh-keygen that cannot start, or fails, is refused, not taken for no match', () => {
    expect(pinWith({ kind: 'unstarted', reason: 'not on the PATH' }).pinned).toEqual({
      refused: 'ssh-keygen could not start: not on the PATH',
    });
    expect(pinWith(exited(255, '', 'Cannot stat\n')).pinned).toEqual({
      refused: 'ssh-keygen -F [192.0.2.4]:2222 -f /h/known_hosts exited 255: Cannot stat',
    });
  });

  test('an unreadable known hosts line is refused, naming the file', () => {
    expect(pinWith(exited(0, 'x ssh-ed25519\n')).pinned).toEqual({
      refused: '/h/known_hosts: a known hosts line cannot be read: x ssh-ed25519',
    });
  });
});
