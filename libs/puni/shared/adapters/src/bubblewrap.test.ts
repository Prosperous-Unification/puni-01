import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { PuniAdapterRoundRequest } from '@puni-monorepo/shared-ports';

/** Loaded in each test's body, so that on a base without bubblewrap.repository.ts the test fails rather than its file. */
const bubblewrapModule = () =>
  // eslint-disable-next-line no-restricted-syntax -- a static import of bubblewrap.repository.ts would break this file on a base without it, so its named tests could prove nothing there
  import('./bubblewrap.repository');

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/** A directory made under `parent`, removed after the test. */
function directoryUnder(parent: string, prefix: string): string {
  let directory: string;
  try {
    directory = mkdtempSync(join(parent, prefix));
  } catch (cause) {
    throw new Error(`could not create a directory under ${parent}`, { cause });
  }
  directories.push(directory);
  return directory;
}

const liesUnderTmp = (path: string) => path === '/tmp' || path.startsWith('/tmp/');

/**
 * A directory outside /tmp, removed after the test: beside this test file, or in the home directory
 * when the checkout lies under /tmp, where the private /tmp rather than the read-only root would hide it.
 */
function directoryOutsideTemporary(): string {
  const here = realpathSync(import.meta.dir);
  const parent = liesUnderTmp(here) ? realpathSync(homedir()) : here;
  if (liesUnderTmp(parent))
    throw new Error(`${parent} lies under /tmp, so no write there shows the read-only root bind`);
  return directoryUnder(parent, 'puni-outside-');
}

const path = process.env['PATH'] ?? '';

function confinedRound(
  directory: string,
): Pick<PuniAdapterRoundRequest, 'confine' | 'workspace' | 'task'> {
  return {
    confine: 'toWorkspace',
    workspace: { kind: 'worktree', directory, environment: {} },
    task: 'find-code',
  };
}

/** Runs `script` with `sh` confined to `scratch` and `kept`, reading `readable` besides. */
async function runConfined(
  scratch: string,
  readable: readonly string[],
  script: string,
  kept: readonly string[] = [],
) {
  const { agentLaunch } = await bubblewrapModule();
  const launch = agentLaunch(confinedRound(scratch), 'sh', { kept, readable }, path);
  if ('blocked' in launch) throw new Error(`no confined sh: ${JSON.stringify(launch.blocked)}`);
  const ran = Bun.spawnSync([...launch.argvOf(['-c', script])], {
    cwd: scratch,
    env: { PATH: path },
  });
  return { code: ran.exitCode, stderr: ran.stderr.toString() };
}

describe('[p20] bubblewrap confinement', () => {
  test('a confined command binds only the scratch worktree writable', async () => {
    const { confinedCommand } = await bubblewrapModule();
    expect(
      confinedCommand('/usr/bin/bwrap', ['codex', 'exec'], {
        writable: '/tmp/scratch',
        kept: [],
        readable: ['/tmp/schema.json'],
      }),
    ).toEqual([
      '/usr/bin/bwrap',
      '--ro-bind',
      '/',
      '/',
      '--dev',
      '/dev',
      '--proc',
      '/proc',
      '--tmpfs',
      '/tmp',
      '--bind',
      '/tmp/scratch',
      '/tmp/scratch',
      '--ro-bind',
      '/tmp/schema.json',
      '/tmp/schema.json',
      '--chdir',
      '/tmp/scratch',
      '--',
      'codex',
      'exec',
    ]);
    const outside = directoryOutsideTemporary();
    const scratch = directoryUnder('/tmp', 'puni-scratch-');
    const hostTemporary = directoryUnder('/tmp', 'puni-host-');
    const ran = await runConfined(
      scratch,
      [],
      `echo found > found.txt; echo escaped > '${outside}/escaped.txt'; echo escaped > '${hostTemporary}/escaped.txt'; true`,
    );
    expect(ran.code).toBe(0);
    expect(readFileSync(join(scratch, 'found.txt'), 'utf8')).toBe('found\n');
    expect(existsSync(join(outside, 'escaped.txt'))).toBe(false);
    expect(existsSync(join(hostTemporary, 'escaped.txt'))).toBe(false);
  });

  test('a confined child whose scratch worktree and schema lie under /tmp writes its test there and reads the schema', async () => {
    const scratch = directoryUnder('/tmp', 'puni-scratch-');
    const schema = join(directoryUnder('/tmp', 'puni-schema-'), 'schema.json');
    writeFileSync(schema, '{"type":"object"}');
    const ran = await runConfined(
      scratch,
      [schema],
      `cat '${schema}' > proof.test.ts && ! echo changed > '${schema}'`,
    );
    expect(ran.code).toBe(0);
    expect(ran.stderr).toContain('Read-only');
    expect(readFileSync(join(scratch, 'proof.test.ts'), 'utf8')).toBe('{"type":"object"}');
    expect(readFileSync(schema, 'utf8')).toBe('{"type":"object"}');
  });

  test('a confined child writes the session directories it keeps, outside its scratch', async () => {
    const scratch = directoryUnder('/tmp', 'puni-scratch-');
    const sessions = directoryOutsideTemporary();
    const ran = await runConfined(scratch, [], `echo saved > '${sessions}/session.jsonl'`, [
      sessions,
    ]);
    expect(ran).toEqual({ code: 0, stderr: '' });
    expect(readFileSync(join(sessions, 'session.jsonl'), 'utf8')).toBe('saved\n');
  });

  test('a confined child writes to /dev/null and reads /dev/urandom', async () => {
    const scratch = directoryUnder('/tmp', 'puni-scratch-');
    const ran = await runConfined(
      scratch,
      [],
      'echo gone > /dev/null && head -c 1 /dev/urandom > /dev/null',
    );
    expect(ran).toEqual({ code: 0, stderr: '' });
  });

  test("a confined child starts its own sandbox, as Codex's tool commands do", async () => {
    const scratch = directoryUnder('/tmp', 'puni-scratch-');
    const ran = await runConfined(
      scratch,
      [],
      'bwrap --ro-bind / / --dev /dev --proc /proc -- true',
    );
    expect(ran).toEqual({ code: 0, stderr: '' });
  });

  test('a host whose bwrap refuses a sandbox inside a confined one blocks an agent that nests one, naming the fix', async () => {
    const { agentLaunch, nestedSandboxProblem } = await bubblewrapModule();
    expect(nestedSandboxProblem(Bun.which('bwrap') ?? 'bwrap')).toBeUndefined();
    const scratch = directoryUnder('/tmp', 'puni-scratch-');
    const bin = join(scratch, 'bin');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'bwrap'),
      "#!/bin/sh\necho 'No permissions to create a new namespace' >&2\nexit 1\n",
    );
    chmodSync(join(bin, 'bwrap'), 0o755);
    writeFileSync(join(bin, 'agent'), '#!/bin/sh\n');
    chmodSync(join(bin, 'agent'), 0o755);
    const mounts = { kept: [], readable: [] };
    const blocked = agentLaunch(confinedRound(scratch), 'agent', mounts, bin, 'own');
    expect(blocked).toMatchObject({ blocked: { kind: 'profile' } });
    const problem =
      'blocked' in blocked && blocked.blocked.kind === 'profile' ? blocked.blocked.problem : '';
    expect(problem).toContain(
      'agent cannot run confined: a sandbox cannot start inside a confined round',
    );
    expect(problem).toContain('No permissions to create a new namespace');
    expect(problem).toContain('apparmor_parser -R /etc/apparmor.d/bwrap-userns-restrict');
    expect(agentLaunch(confinedRound(scratch), 'agent', mounts, bin)).toHaveProperty('argvOf');
  });

  test('a host without bwrap refuses a confined session naming bwrap', async () => {
    const { agentLaunch } = await bubblewrapModule();
    const scratch = directoryUnder('/tmp', 'puni-scratch-');
    const nowhere = join(scratch, 'no-bin');
    expect(agentLaunch(confinedRound(scratch), 'sh', { kept: [], readable: [] }, nowhere)).toEqual({
      blocked: { kind: 'agentCommand', command: 'bwrap' },
    });
    const unconfined = agentLaunch(
      { ...confinedRound(scratch), confine: undefined },
      'sh',
      { kept: [], readable: [] },
      nowhere,
    );
    expect('argvOf' in unconfined ? unconfined.argvOf(['-c', 'true']) : unconfined).toEqual([
      'sh',
      '-c',
      'true',
    ]);
  });
});
