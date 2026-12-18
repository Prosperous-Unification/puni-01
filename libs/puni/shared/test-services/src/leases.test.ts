import { expect, onTestFinished, test } from 'bun:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const hostRepositoryPath = new URL(
  '../../adapters/src/test-service-host.repository.ts',
  import.meta.url,
).pathname;

async function loadLibrary() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  return import('./index');
}

function scratchDirectory(): string {
  const scratch = mkdtempSync(join(tmpdir(), 'puni-leases-'));
  onTestFinished(() => {
    rmSync(scratch, { recursive: true, force: true });
  });
  return scratch;
}

/** The machine's own files through node:fs, as far as an owner's judgement reads them. */
const hostFiles = {
  readText: (path: string) => readFileSync(path, 'utf8'),
  readLink: (path: string) => readlinkSync(path),
};

const minute = 60_000;
const database = `puni_lease_${'0123456789abcdef'.repeat(2)}`;

test('[p10] a lease is released when its owner is gone or its expiry passed', async () => {
  const { leaseVerdictOf, readProcessOwner } = await loadLibrary();
  const live = readProcessOwner(hostFiles);
  const [boot = '', namespace = '', , started = ''] = live.split(' ');
  const ended = Bun.spawn(['true']);
  await ended.exited;
  const gone = [boot, namespace, String(ended.pid), started].join(' ');
  // Another machine's process, as on a remote target: its start of the machine is not this one.
  const unjudgeable = [crypto.randomUUID(), namespace, '1', '1'].join(' ');
  const now = new Date('2026-12-16T12:00:00.000Z');
  const commented = (owner: string, expires: Date) => ({
    database,
    comment: JSON.stringify({ owner, expires: expires.toISOString() }),
  });
  const ahead = new Date(now.getTime() + 10 * minute);
  const passed = new Date(now.getTime() - minute);
  const verdictOf = (lease: { database: string; comment: string | undefined }) =>
    leaseVerdictOf(lease, now, hostFiles);

  expect({
    liveWithinExpiry: verdictOf(commented(live, ahead)),
    liveExpiryPassed: verdictOf(commented(live, passed)),
    goneWithinExpiry: verdictOf(commented(gone, ahead)),
    unjudgeableWithinExpiry: verdictOf(commented(unjudgeable, ahead)),
    unjudgeableExpiryPassed: verdictOf(commented(unjudgeable, passed)),
    uncommented: verdictOf({ database, comment: undefined }),
  }).toEqual({
    liveWithinExpiry: 'held',
    liveExpiryPassed: 'released',
    goneWithinExpiry: 'released',
    unjudgeableWithinExpiry: 'held',
    unjudgeableExpiryPassed: 'released',
    uncommented: 'interrupted',
  });
  for (const comment of [
    'not json',
    JSON.stringify({ owner: live }),
    '{"owner":"","expires":"x"}',
  ]) {
    assert.throws(
      () => verdictOf({ database, comment }),
      (caught: unknown) => caught instanceof Error && caught.message.includes(database),
    );
  }
});

/** A docker on PATH that records each call's arguments and DOCKER_HOST, and lists no lease. */
function stubDocker(scratch: string) {
  const bin = join(scratch, 'bin');
  mkdirSync(bin);
  const calls = join(scratch, 'calls.jsonl');
  const stub = `#!${process.execPath}
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
const call = { args, dockerHost: process.env['DOCKER_HOST'] ?? null };
appendFileSync(${JSON.stringify(calls)}, JSON.stringify(call) + '\\n');
if (args.some((arg) => arg.includes('json_agg'))) console.log('[]');
`;
  writeFileSync(join(bin, 'docker'), stub, { mode: 0o755 });
  const recorded = () =>
    readFileSync(calls, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as PuniRecordedCall);
  return { bin, recorded };
}

interface PuniRecordedCall {
  readonly args: readonly string[];
  readonly dockerHost: string | null;
}

/** This process's environment with `bin` first on PATH and no DOCKER_HOST of its own. */
function environmentWithStub(bin: string): Record<string, string | undefined> {
  return { ...process.env, DOCKER_HOST: undefined, PATH: `${bin}:${process.env['PATH'] ?? ''}` };
}

/** The test's own process runner over Bun.spawn, which finds the stub docker. */
function stubRunner(bin: string) {
  return {
    async runAwaited(
      argv: readonly string[],
      options: {
        readonly cwd: string;
        readonly env?: Readonly<Record<string, string | undefined>>;
      },
    ) {
      const child = Bun.spawn([...argv], {
        cwd: options.cwd,
        env: { ...environmentWithStub(bin), ...options.env },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      return { kind: 'exited' as const, exitCode, stdout, stderr };
    },
  };
}

/** What a psql statement of a lease command does. */
function statementKindOf(statement: string): string {
  const kinds: readonly (readonly [RegExp, string])[] = [
    [/^DO .*pg_advisory_lock\(/u, 'lock'],
    [/^DO .*pg_advisory_unlock\(/u, 'unlock'],
    [/^CREATE DATABASE puni_lease_\w+$/u, 'create'],
    [/^COMMENT ON DATABASE puni_lease_\w+ IS '/u, 'comment'],
    [/^DROP DATABASE IF EXISTS puni_lease_\w+ WITH \(FORCE\)$/u, 'drop'],
    [/^SELECT .* FROM pg_database /u, 'list'],
  ];
  return kinds.find(([pattern]) => pattern.test(statement))?.[1] ?? statement;
}

const targets = [
  { kind: 'local' as const, name: 'local' as const },
  { kind: 'remote' as const, name: 'm4', sshAlias: 'remote.test' },
];
const startedState = (target: string) => ({
  target,
  credentials: { keycloakAdminPassword: 'generated-a', postgresPassword: 'generated-b' },
  services: { postgres: { pin: 'postgres@sha256:0', port: 41_000 } },
});

test("[p20] lease commands run psql in the server container with the target's DOCKER_HOST", async () => {
  const { leaseServerOf, listLeases, releaseLease, renewLease, servicesNamespaceIn, takeLease } =
    await loadLibrary();
  const scratch = scratchDirectory();
  const { bin, recorded } = stubDocker(scratch);
  const processRunner = stubRunner(bin);
  const namespace = servicesNamespaceIn(join(scratch, 'state'));
  const clock = { now: () => new Date('2026-12-16T12:00:00.000Z') };
  const ids = { unique: () => crypto.randomUUID() };
  for (const target of targets) {
    const server = leaseServerOf(namespace, target, startedState(target.name));
    assert.ok(server, 'a state with Postgres started names its server');
    const lease = await takeLease({ processRunner, clock, ids }, server, 'an owner');
    expect(lease.url.pathname).toBe(`/${lease.database}`);
    await renewLease({ processRunner, clock }, server, lease);
    await releaseLease(processRunner, server, lease);
    expect(await listLeases(processRunner, server)).toEqual([]);
  }
  const commandsOn = (container: string, dockerHost: string | null) =>
    [
      ['lock', 'create', 'comment', 'unlock'],
      ['lock', 'comment', 'unlock'],
      ['drop'],
      ['lock', 'list', 'unlock'],
    ].map((statements) => ({ head: ['exec', container, 'psql'], dockerHost, statements }));
  expect(
    recorded().map(({ args, dockerHost }) => ({
      head: args.slice(0, 3),
      dockerHost,
      statements: args
        .filter((arg) => arg.startsWith('--command='))
        .map((arg) => statementKindOf(arg.slice('--command='.length))),
    })),
  ).toEqual([
    ...commandsOn('puni-services-local-postgres', null),
    ...commandsOn('puni-services-m4-postgres', 'ssh://remote.test'),
  ]);
  for (const { args } of recorded()) expect(args).toContain('--set=ON_ERROR_STOP=1');
}, 30_000);

test('[p20] the exit helper drops a lease with the target transport once its holder is killed', async () => {
  const { leaseServerOf, releaseLeaseWithThisProcess, servicesNamespaceIn } = await loadLibrary();
  const scratch = scratchDirectory();
  const { bin, recorded } = stubDocker(scratch);
  const namespace = servicesNamespaceIn(join(scratch, 'state'));
  const lease = { database, owner: 'an owner', expires: new Date(), url: new URL('postgres://x') };
  const argvs: (readonly string[])[] = [];
  for (const target of targets) {
    const server = leaseServerOf(namespace, target, startedState(target.name));
    assert.ok(server, 'a state with Postgres started names its server');
    releaseLeaseWithThisProcess(
      { releaseWithThisProcess: (argv) => argvs.push(argv) },
      server,
      lease,
    );
  }
  expect(argvs.map((argv) => argv.slice(0, argv.indexOf('exec') + 2))).toEqual([
    ['docker', 'exec', 'puni-services-local-postgres'],
    ['env', 'DOCKER_HOST=ssh://remote.test', 'docker', 'exec', 'puni-services-m4-postgres'],
  ]);

  // A holder of its own, through the adapters' repository, killed before it could release.
  const holder = join(scratch, 'holder.ts');
  writeFileSync(
    holder,
    `import { createTestServiceHost } from ${JSON.stringify(hostRepositoryPath)};
createTestServiceHost().releaseWithThisProcess(JSON.parse(process.argv[2] ?? '[]'));
console.log('registered');
setInterval(() => undefined, 1_000);
`,
  );
  const child = Bun.spawn([process.execPath, holder, JSON.stringify(argvs[1])], {
    env: environmentWithStub(bin),
    stdout: 'pipe',
    stderr: 'inherit',
  });
  onTestFinished(() => {
    child.kill('SIGKILL');
  });
  const reader = child.stdout.getReader();
  const { value } = await reader.read();
  expect(new TextDecoder().decode(value).trim()).toBe('registered');
  expect(existsSync(join(scratch, 'calls.jsonl'))).toBe(false);
  child.kill('SIGKILL');
  await child.exited;
  const deadline = Date.now() + 10_000;
  while (!existsSync(join(scratch, 'calls.jsonl')) && Date.now() < deadline) await Bun.sleep(20);
  expect(recorded().map(({ args, dockerHost }) => ({ args, dockerHost }))).toEqual([
    { args: argvs[1]?.slice(3) ?? [], dockerHost: 'ssh://remote.test' },
  ]);
}, 30_000);

test('[p20] lease names, servers and the docker runner fail loudly on what they do not find', async () => {
  const { leaseServerOf, requireLeaseDatabase, runDocker, servicesNamespaceIn, takeLease } =
    await loadLibrary();
  const namespace = servicesNamespaceIn('/state');
  const [local, remote] = targets;
  assert.ok(local && remote, 'both targets are listed');
  const unstarted = { ...startedState('local'), services: {} };
  expect(leaseServerOf(namespace, local, unstarted)).toBeUndefined();
  const forwarded = startedState('m4');
  const server = leaseServerOf(namespace, remote, {
    ...forwarded,
    services: {
      postgres: { ...forwarded.services.postgres, forward: { port: 42_000, owner: 'o' } },
    },
  });
  // A remote's Postgres is reached through the local end of its forward.
  const { host, username, password, pathname } = server?.url ?? new URL('postgres://none');
  expect({ host, username, password, pathname }).toEqual({
    host: '127.0.0.1:42000',
    username: 'postgres',
    password: 'generated-b',
    pathname: '/postgres',
  });

  for (const name of ['puni_lease_x', `${database}; DROP DATABASE postgres`, 'postgres']) {
    assert.throws(
      () => requireLeaseDatabase(name),
      (caught: unknown) => caught instanceof Error && caught.message.includes(JSON.stringify(name)),
    );
  }
  const unstartedRunner = {
    runAwaited: () => Promise.resolve({ kind: 'unstarted' as const, reason: 'ENOENT' }),
  };
  await assert.rejects(
    runDocker(unstartedRunner, local, ['version']),
    (caught: unknown) => caught instanceof Error && /^docker .*ENOENT/u.test(caught.message),
  );
  assert.ok(server, 'the forwarded server is named');
  const quoting = { unique: () => "0123'; DROP DATABASE postgres; --" };
  await assert.rejects(
    takeLease(
      { processRunner: unstartedRunner, clock: { now: () => new Date() }, ids: quoting },
      server,
      'o',
    ),
    (caught: unknown) =>
      caught instanceof Error && caught.message.includes('DROP DATABASE postgres'),
  );
});
