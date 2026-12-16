import { afterAll, expect, onTestFinished, test } from 'bun:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const checkoutRoot = new URL('../../../../../', import.meta.url).pathname;
const indexPath = new URL('./index.ts', import.meta.url).pathname;
const adapterPathOf = (file: string): string =>
  new URL(`../../adapters/src/${file}.repository.ts`, import.meta.url).pathname;

/** Above what `bun test` gives a case: the pull of the pinned image and its start. */
const startTimeoutMs = 300_000;
const minute = 60_000;

async function loadLibrary() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  return import('./index');
}

/** The machine's own files through node:fs, as far as pins and owners are read. */
const hostFiles = {
  exists: (path: string) => existsSync(path),
  readText: (path: string) => readFileSync(path, 'utf8'),
  readLink: (path: string) => readlinkSync(path),
};

/** The test's own process runner over Bun.spawn. */
const processRunner = {
  async runAwaited(
    argv: readonly string[],
    options: { readonly cwd: string; readonly env?: Readonly<Record<string, string | undefined>> },
  ) {
    const child = Bun.spawn([...argv], {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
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

async function docker(...args: readonly string[]): Promise<string> {
  const answer = await processRunner.runAwaited(['docker', ...args], { cwd: '/' });
  assert.equal(answer.exitCode, 0, `docker ${args.join(' ')}: ${answer.stderr}`);
  return answer.stdout.trim();
}

const container = `puni-test-leases-${crypto.randomUUID()}`;
const password = crypto.randomUUID().replaceAll('-', '');

/** Removes the container once this process is gone, however it ended. */
function removeWithThisProcess(): void {
  const script = 'cat > /dev/null; docker rm --force --volumes "$0"';
  Bun.spawn(['sh', '-c', script, container], {
    stdin: 'pipe',
    stdout: 'ignore',
    stderr: 'ignore',
    detached: true,
  }).unref();
}

/** A SQL query on the container's server, outside any lease function, as its superuser. */
const query = (sql: string): Promise<string> =>
  docker('exec', container, 'psql', '--username=postgres', '--no-psqlrc', '-tAc', sql);

const leaseDatabases = async (): Promise<string[]> =>
  (await query("SELECT datname FROM pg_database WHERE datname LIKE 'puni_lease_%' ORDER BY 1"))
    .split('\n')
    .filter((name) => name !== '');

/** Starts the pinned Postgres, labelled as a test container, with the shared server's password. */
async function startServer() {
  const { ownerLabel, readPinnedService, readProcessOwner, sharedServerSettings } =
    await loadLibrary();
  const pinned = readPinnedService(hostFiles, checkoutRoot, 'postgres', 'unused');
  const credentials = { postgresPassword: password, keycloakAdminPassword: 'unused' };
  removeWithThisProcess();
  await docker(
    'run',
    '--detach',
    '--name',
    container,
    '--label',
    `${ownerLabel}=${readProcessOwner(hostFiles)}`,
    ...sharedServerSettings('postgres', pinned.settings, credentials).flatMap((setting) => [
      '--env',
      setting,
    ]),
    ...pinned.options,
    pinned.image,
    ...pinned.command,
  );
  // Over TCP, which the server of the image's set-up does not listen on, so this is the real one.
  const deadline = Date.now() + 120_000;
  for (;;) {
    const ready = await processRunner.runAwaited(
      ['docker', 'exec', '--env', `PGPASSWORD=${password}`, container].concat([
        'psql',
        '--host=127.0.0.1',
        '--username=postgres',
        '-tAc',
        'SELECT 1',
      ]),
      { cwd: '/' },
    );
    if (ready.stdout.trim() === '1') break;
    assert.ok(Date.now() < deadline, `the test server never answered: ${ready.stderr}`);
    await Bun.sleep(250);
  }
  const url = new URL(`postgres://127.0.0.1:5432/postgres`);
  url.username = 'postgres';
  url.password = password;
  return { target: { kind: 'local', name: 'local' } as const, container, url };
}

let started: ReturnType<typeof startServer> | undefined;
const server = () => (started ??= startServer());

afterAll(async () => {
  if (started === undefined) return;
  await docker('rm', '--force', '--volumes', container);
});

/** The database `url` names, as a connection to it with its password sees it. */
const connectedDatabaseOf = (url: URL): Promise<string> =>
  docker('exec', container, 'psql', url.href, '--no-psqlrc', '-tAc', 'SELECT current_database()');

test(
  '[p10] two leases are two databases, dropped on release and when a holder is killed',
  async () => {
    const library = await loadLibrary();
    const { leaseHoldingOf, listLeases, readProcessOwner, releaseLease, renewLease, takeLease } =
      library;
    const leaseServer = await server();
    const owner = readProcessOwner(hostFiles);
    const clock = { now: () => new Date() };
    const ids = { unique: () => crypto.randomUUID() };
    const first = await takeLease({ processRunner, clock, ids }, leaseServer, owner);
    const second = await takeLease({ processRunner, clock, ids }, leaseServer, owner);
    expect(first.database).not.toBe(second.database);
    expect(await connectedDatabaseOf(first.url)).toBe(first.database);
    expect(await connectedDatabaseOf(second.url)).toBe(second.database);
    expect(await leaseDatabases()).toEqual([first.database, second.database].toSorted());

    const expiryOf = async (database: string) => {
      const listed = (await listLeases(processRunner, leaseServer)).find(
        (lease) => lease.database === database,
      );
      assert.ok(listed, `${database} is listed`);
      return leaseHoldingOf(listed)?.expires.getTime();
    };
    expect(await expiryOf(first.database)).toBe(first.expires.getTime());
    const later = { now: () => new Date(Date.now() + 5 * minute) };
    const renewed = await renewLease({ processRunner, clock: later }, leaseServer, first);
    expect(await expiryOf(first.database)).toBe(renewed.expires.getTime());
    expect(renewed.expires.getTime()).toBeGreaterThan(first.expires.getTime());

    await releaseLease(processRunner, leaseServer, first);
    expect(await leaseDatabases()).toEqual([second.database]);
    await releaseLease(processRunner, leaseServer, second);

    // A holder of its own, through the adapters' repositories, killed with SIGKILL.
    const scratch = mkdtempSync(join(tmpdir(), 'puni-lease-holder-'));
    onTestFinished(() => {
      rmSync(scratch, { recursive: true, force: true });
    });
    const holder = join(scratch, 'holder.ts');
    writeFileSync(
      holder,
      `import { createBunProcessRunner } from ${JSON.stringify(adapterPathOf('bun-process-runner'))};
import { createNodeFileSystem } from ${JSON.stringify(adapterPathOf('node-file-system'))};
import { createSystemClock } from ${JSON.stringify(adapterPathOf('system-clock'))};
import { createSystemIds } from ${JSON.stringify(adapterPathOf('system-ids'))};
import { createTestServiceHost } from ${JSON.stringify(adapterPathOf('test-service-host'))};
import { readProcessOwner, releaseLeaseWithThisProcess, takeLease } from ${JSON.stringify(indexPath)};
const { target, container, url } = JSON.parse(process.argv[2] ?? '{}');
const server = { target, container, url: new URL(url) };
const ports = { processRunner: createBunProcessRunner(), clock: createSystemClock(), ids: createSystemIds() };
const lease = await takeLease(ports, server, readProcessOwner(createNodeFileSystem()));
releaseLeaseWithThisProcess(createTestServiceHost(), server, lease);
console.log(lease.database);
setInterval(() => undefined, 1_000);
`,
    );
    const passed = JSON.stringify({ ...leaseServer, url: leaseServer.url.href });
    const child = Bun.spawn([process.execPath, holder, passed], {
      stdout: 'pipe',
      stderr: 'inherit',
    });
    onTestFinished(() => {
      child.kill('SIGKILL');
    });
    const { value } = await child.stdout.getReader().read();
    const held = new TextDecoder().decode(value).trim();
    expect(await leaseDatabases()).toEqual([held]);
    child.kill('SIGKILL');
    await child.exited;
    const deadline = Date.now() + 30_000;
    while ((await leaseDatabases()).length > 0 && Date.now() < deadline) await Bun.sleep(100);
    expect(await leaseDatabases()).toEqual([]);
  },
  startTimeoutMs,
);

test(
  '[p10] an interrupted lease creation is dropped by sweep, and sweep waits for a creation in progress',
  async () => {
    const library = await loadLibrary();
    const { dropLease, leaseLockKey, leaseVerdictOf, listLeases, readProcessOwner, takeLease } =
      library;
    const leaseServer = await server();
    /** What sweep does with the leases it lists: drops every one not held. */
    const sweep = async () => {
      const now = new Date();
      const verdicts = (await listLeases(processRunner, leaseServer)).map((lease) => ({
        database: lease.database,
        verdict: leaseVerdictOf(lease, now, hostFiles),
      }));
      for (const { database, verdict } of verdicts) {
        if (verdict !== 'held') await dropLease(processRunner, leaseServer, database);
      }
      return verdicts;
    };
    /** One psql session of `statements`, named `name` among the server's sessions. */
    const session = (name: string, statements: readonly string[]) =>
      processRunner.runAwaited(
        ['docker', 'exec', '--env', `PGAPPNAME=${name}`, container, 'psql']
          .concat(['--username=postgres', '--no-psqlrc', '--set=ON_ERROR_STOP=1'])
          .concat(statements.map((statement) => `--command=${statement}`)),
        { cwd: '/' },
      );
    const untilCreated = async (database: string) => {
      const deadline = Date.now() + 30_000;
      while (!(await leaseDatabases()).includes(database)) {
        assert.ok(Date.now() < deadline, `${database} was never created`);
        await Bun.sleep(50);
      }
    };
    const lock = `SELECT pg_advisory_lock(${String(leaseLockKey)})`;
    const unlock = `SELECT pg_advisory_unlock(${String(leaseLockKey)})`;
    const newDatabase = () => `puni_lease_${crypto.randomUUID().replaceAll('-', '')}`;

    // A creation whose session dies between CREATE DATABASE and COMMENT.
    const interrupted = newDatabase();
    const dying = session('puni-interrupted-creation', [
      lock,
      `CREATE DATABASE ${interrupted}`,
      'SELECT pg_sleep(60)',
    ]);
    await untilCreated(interrupted);
    await query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'puni-interrupted-creation'",
    );
    expect((await dying).exitCode).not.toBe(0);
    expect(await sweep()).toEqual([{ database: interrupted, verdict: 'interrupted' }]);
    expect(await leaseDatabases()).toEqual([]);

    // A creation still in progress, holding the lock until its comment is written.
    const clock = { now: () => new Date() };
    const ids = { unique: () => crypto.randomUUID() };
    const owner = readProcessOwner(hostFiles);
    const taken = await takeLease({ processRunner, clock, ids }, leaseServer, owner);
    const comment = (await listLeases(processRunner, leaseServer))[0]?.comment ?? '';
    const slow = newDatabase();
    let creationEnded = 0;
    const creating = session('puni-slow-creation', [
      lock,
      `CREATE DATABASE ${slow}`,
      'SELECT pg_sleep(2)',
      `COMMENT ON DATABASE ${slow} IS '${comment.replaceAll("'", "''")}'`,
      unlock,
    ]).then((answer) => {
      creationEnded = Date.now();
      return answer;
    });
    await untilCreated(slow);
    const verdicts = await sweep();
    const sweepEnded = Date.now();
    expect((await creating).exitCode).toBe(0);
    expect(creationEnded).toBeGreaterThan(0);
    expect(sweepEnded).toBeGreaterThanOrEqual(creationEnded);
    expect(verdicts).toEqual(
      [
        { database: taken.database, verdict: 'held' as const },
        { database: slow, verdict: 'held' as const },
      ].toSorted((one, other) => one.database.localeCompare(other.database)),
    );
    for (const database of [taken.database, slow]) {
      await dropLease(processRunner, leaseServer, database);
    }
    expect(await leaseDatabases()).toEqual([]);
  },
  startTimeoutMs,
);
