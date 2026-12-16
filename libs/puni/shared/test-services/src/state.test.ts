import { expect, onTestFinished, test } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const indexPath = new URL('./index.ts', import.meta.url).pathname;
const nodeFileSystemPath = new URL(
  '../../adapters/src/node-file-system.repository.ts',
  import.meta.url,
).pathname;
const pattern = '^[a-z][a-z0-9-]{0,23}$';
const namespace = 'pid:[4026531836]';

async function loadLibrary() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  return import('./index');
}

function scratchDirectory(): string {
  const scratch = mkdtempSync(join(tmpdir(), 'puni-state-'));
  onTestFinished(() => {
    rmSync(scratch, { recursive: true, force: true });
  });
  return scratch;
}

/** Writes `text` as `name` in `scratch` and starts it there with Bun. */
async function startScript(scratch: string, name: string, text: string, args: readonly string[]) {
  await Bun.write(join(scratch, name), text);
  return Bun.spawn([process.execPath, name, ...args], {
    cwd: scratch,
    stdout: 'pipe',
    stderr: 'pipe',
  });
}

/** What a started script printed, and how it ended. */
async function outputOf(child: Awaited<ReturnType<typeof startScript>>) {
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, exitCode };
}

/** /proc/<id>/stat of a process, with its start as the 22nd field. */
function statOf(id: string, started: string): string {
  const after = ['S', ...Array.from({ length: 18 }, (_, index) => String(index)), started, '0'];
  return `${id} (bun) ${after.join(' ')}\n`;
}

const missing = (path: string) =>
  Object.assign(new Error(`${path} is missing`), { code: 'ENOENT' });

/** Files of `texts` on a machine in its start boot-1, where processes 7 (this one) and 8 run. */
function hostOf(texts: Readonly<Record<string, string>> = {}) {
  const nodes = new Map(Object.entries(texts));
  nodes.set('/proc/sys/kernel/random/boot_id', 'boot-1\n');
  nodes.set('/proc/7/stat', statOf('7', '900'));
  nodes.set('/proc/8/stat', statOf('8', '950'));
  nodes.set('/proc/self/stat', statOf('7', '900'));
  return {
    nodes,
    readText(path: string): string {
      const text = nodes.get(path);
      if (text === undefined) throw missing(path);
      return text;
    },
    readLink: () => namespace,
    exists: (path: string) => nodes.has(path),
    writeNew(path: string, text: string) {
      if (nodes.has(path)) throw Object.assign(new Error(`${path} exists`), { code: 'EEXIST' });
      nodes.set(path, text);
    },
    write(path: string, text: string) {
      nodes.set(path, text);
    },
    remove(path: string) {
      if (!nodes.delete(path)) throw missing(path);
    },
    makeDirectory() {
      // Every directory of the stand-in is there.
    },
  };
}

/** A host configuration whose test-services.json holds `content`; undefined is no file. */
function configurationOf(content: unknown) {
  const asked: string[] = [];
  return {
    asked,
    read(name: string): Promise<unknown> {
      asked.push(name);
      return Promise.resolve(name === 'test-services' ? content : undefined);
    },
  };
}

const naming =
  (...parts: readonly string[]) =>
  (caught: unknown): boolean =>
    caught instanceof Error && parts.every((part) => caught.message.includes(part));

test("[p10] a target's state file is owner-only and its credentials print masked", async () => {
  const scratch = scratchDirectory();
  const script = `
import { createNodeFileSystem } from ${JSON.stringify(nodeFileSystemPath)};
import { generateCredentials, maskedCredentials, servicesNamespaceIn, statePathOf, writeTargetState } from ${JSON.stringify(indexPath)};
const files = createNodeFileSystem();
const namespace = servicesNamespaceIn(process.argv[2]);
const credentials = generateCredentials({ unique: () => crypto.randomUUID() });
const state = { target: 'local', credentials, services: { postgres: { pin: 'postgres@sha256:${'a'.repeat(64)}', port: 55432 } } };
writeTargetState(files, namespace, state);
writeTargetState(files, namespace, { ...state, services: { ...state.services, keycloak: { pin: 'keycloak@sha256:${'b'.repeat(64)}', port: 58080 } } });
console.log(JSON.stringify({ path: statePathOf(namespace, 'local'), directory: namespace.stateDirectory, credentials, masked: maskedCredentials(credentials) }));
`;
  const states = join(scratch, 'state');
  const { stdout, stderr, exitCode } = await outputOf(
    await startScript(scratch, 'write-state.ts', script, [states]),
  );
  expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: '' });
  const { path, directory, credentials, masked } = JSON.parse(stdout) as {
    path: string;
    directory: string;
    credentials: Record<string, string>;
    masked: Record<string, string>;
  };
  expect(path).toBe(join(states, 'puni-services', 'test-services-local.json'));
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(statSync(directory).mode & 0o777).toBe(0o700);
  expect(readdirSync(directory)).toEqual(['test-services-local.json']);
  const written = JSON.parse(readFileSync(path, 'utf8')) as { services: object };
  expect(Object.keys(written.services)).toEqual(['postgres', 'keycloak']);
  const shown = JSON.stringify(masked);
  for (const [name, password] of Object.entries(credentials)) {
    expect(password.length).toBeGreaterThanOrEqual(32);
    expect(shown.includes(password)).toBe(false);
    expect(masked[name]).toBe(`${password.slice(0, 4)}…`);
  }
  expect(credentials['keycloakAdminPassword']).not.toBe(credentials['postgresPassword']);
}, 30_000);

test('[p10] with no test-services.json only local is a target, and it works', async () => {
  const { readServiceTargets, serviceTargetOf, servicesNamespaceIn, statePathOf } =
    await loadLibrary();
  const configuration = configurationOf(undefined);
  const targets = await readServiceTargets(configuration);
  expect(configuration.asked).toEqual(['test-services']);
  expect([...targets.targets.keys()]).toEqual(['local']);
  const local = { kind: 'local', name: 'local' } as const;
  expect(serviceTargetOf(targets)).toEqual(local);
  expect(serviceTargetOf(targets, 'local')).toEqual(local);
  expect(statePathOf(servicesNamespaceIn('/state/'), serviceTargetOf(targets).name)).toBe(
    '/state/puni-services/test-services-local.json',
  );
});

test('[p20] a target the host file does not name is refused naming the file', async () => {
  const { readServiceTargets, serviceTargetOf } = await loadLibrary();
  const targets = await readServiceTargets(
    configurationOf({ targets: { m4: { ssh: 'm4docker' } } }),
  );
  expect(serviceTargetOf(targets, 'm4')).toEqual({
    kind: 'remote',
    name: 'm4',
    sshAlias: 'm4docker',
  });
  assert.throws(() => serviceTargetOf(targets, 'm5'), naming('test-services.json', '"m5"'));
  const none = await readServiceTargets(configurationOf(undefined));
  assert.throws(() => serviceTargetOf(none, 'm4'), naming('test-services.json', '"m4"'));
});

test('[p10] target names outside the safe pattern and a remote named local are refused', async () => {
  const { readServiceTargets, serviceTargetOf, servicesNamespaceIn, statePathOf } =
    await loadLibrary();
  const local = await readServiceTargets(configurationOf(undefined));
  const refused = [
    'a/b',
    '..',
    '../m4',
    'm4/..',
    'M4',
    'mA',
    'a'.repeat(25),
    '4m',
    '',
    '-m',
    'a.b',
  ];
  for (const name of refused) {
    assert.throws(() => serviceTargetOf(local, name), naming(pattern, JSON.stringify(name)));
    assert.throws(() => statePathOf(servicesNamespaceIn('/state'), name), naming(pattern));
    await assert.rejects(
      readServiceTargets(configurationOf({ targets: { [name]: { ssh: 'm4docker' } } })),
      naming('test-services.json', pattern, JSON.stringify(name)),
    );
  }
  await assert.rejects(
    readServiceTargets(configurationOf({ targets: { local: { ssh: 'm4docker' } } })),
    naming('test-services.json', pattern, 'local'),
  );
  const valid = ['m', 'm4', 'm4-docker', `a${'b'.repeat(23)}`];
  const targets = await readServiceTargets(
    configurationOf({ targets: Object.fromEntries(valid.map((name) => [name, { ssh: 'host' }])) }),
  );
  for (const name of valid) expect(serviceTargetOf(targets, name).name).toBe(name);
  for (const extra of [{ ssh: 'h', user: 'root' }, { ssh: '-oProxyCommand=x' }, {}]) {
    await assert.rejects(
      readServiceTargets(configurationOf({ targets: { m4: extra } })),
      naming('test-services.json'),
    );
  }
});

test('[p10] concurrent writers of one target are serialized and the state is replaced atomically', async () => {
  const scratch = scratchDirectory();
  const writer = `
import { createNodeFileSystem } from ${JSON.stringify(nodeFileSystemPath)};
import { lockPathOf, makeStateDirectory, readProcessOwner, readTargetState, releaseLock, servicesNamespaceIn, tryTakeLock, writeTargetState } from ${JSON.stringify(indexPath)};
const files = createNodeFileSystem();
const namespace = servicesNamespaceIn(process.argv[2]);
const owner = readProcessOwner(files);
const lock = lockPathOf(namespace, 'local');
makeStateDirectory(files, namespace);
const padding = 'x'.repeat(300000);
for (let round = 0; round < Number(process.argv[3]); round += 1) {
  while (tryTakeLock(files, lock, owner).kind !== 'taken') await Bun.sleep(1);
  const port = (readTargetState(files, namespace, 'local')?.services.postgres?.port ?? 1000) + 1;
  const credentials = { keycloakAdminPassword: 'k'.repeat(32), postgresPassword: 'p'.repeat(32) };
  writeTargetState(files, namespace, { target: 'local', credentials, services: { postgres: { pin: owner + padding, port } } });
  releaseLock(files, lock, owner);
}
`;
  const states = join(scratch, 'state');
  const path = join(states, 'puni-services', 'test-services-local.json');
  const writers = 4;
  const rounds = 20;
  const children = await Promise.all(
    Array.from({ length: writers }, async (_, index) =>
      startScript(scratch, `writer-${String(index)}.ts`, writer, [states, String(rounds)]),
    ),
  );
  const progress = { running: true };
  const ended = Promise.all(children.map(outputOf)).finally(() => {
    progress.running = false;
  });
  const partial: number[] = [];
  let whole = 0;
  while (progress.running) {
    if (existsSync(path)) {
      const text = readFileSync(path, 'utf8');
      try {
        const pin = (JSON.parse(text) as { services: { postgres: { pin: string } } }).services
          .postgres.pin;
        if (pin.endsWith('x'.repeat(300000))) whole += 1;
        else partial.push(text.length);
      } catch {
        partial.push(text.length);
      }
    }
    await Bun.sleep(0);
  }
  for (const { exitCode, stderr } of await ended) {
    expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: '' });
  }
  expect(partial).toEqual([]);
  expect(whole).toBeGreaterThan(0);
  const state = JSON.parse(readFileSync(path, 'utf8')) as {
    services: { postgres: { port: number } };
  };
  expect(state.services.postgres.port).toBe(1000 + writers * rounds);
  expect(readdirSync(join(states, 'puni-services'))).toEqual(['test-services-local.json']);

  const { replaceGuardPathOf, tryTakeLock } = await loadLibrary();
  const lock = '/state/test-services-local.lock';
  const own = `boot-1 ${namespace} 7 900`;
  const endedOwner = `boot-1 ${namespace} 5 950`;
  const gone = hostOf({ [lock]: endedOwner });
  expect(tryTakeLock(gone, lock, own)).toEqual({ kind: 'taken' });
  expect(gone.nodes.get(lock)).toBe(own);
  // The replace guard stays: no guard is removed during a takeover.
  expect(gone.nodes.get(replaceGuardPathOf(lock, [endedOwner]))).toBe(own);
  const live = `boot-1 ${namespace} 8 950`;
  const held = hostOf({ [lock]: live });
  expect(tryTakeLock(held, lock, own)).toEqual({ kind: 'held', path: lock, owner: live });
  expect(held.nodes.get(lock)).toBe(live);
}, 60_000);

test("[p20] the host file's default target is what the runner resolves, else local", async () => {
  const { readServiceTargets, serviceTargetOf } = await loadLibrary();
  const targets = { m4: { ssh: 'm4docker' } };
  const chosen = await readServiceTargets(configurationOf({ default: 'm4', targets }));
  expect(serviceTargetOf(chosen)).toEqual({ kind: 'remote', name: 'm4', sshAlias: 'm4docker' });
  expect(serviceTargetOf(chosen, 'local')).toEqual({ kind: 'local', name: 'local' });
  const unchosen = await readServiceTargets(configurationOf({ targets }));
  expect(serviceTargetOf(unchosen)).toEqual({ kind: 'local', name: 'local' });
  await assert.rejects(
    readServiceTargets(configurationOf({ default: 'm5', targets })),
    naming('test-services.json', '"m5"'),
  );
});

test('[p20] a target lock left by an earlier boot is taken over', async () => {
  const { isProcessOwnerFromEarlierBoot, isProcessOwnerGone, tryTakeLock } = await loadLibrary();
  const lock = '/state/test-services-m4.lock';
  const own = `boot-1 ${namespace} 7 900`;
  // The id and start time of a process running now, recorded under the machine's start before.
  const earlier = `boot-0 ${namespace} 8 950`;
  const host = hostOf({ [lock]: earlier });
  expect(isProcessOwnerGone(earlier, host)).toBe(false);
  expect(isProcessOwnerFromEarlierBoot(earlier, host)).toBe(true);
  expect(tryTakeLock(host, lock, own)).toEqual({ kind: 'taken' });
  expect(host.nodes.get(lock)).toBe(own);
  const live = `boot-1 ${namespace} 8 950`;
  expect(isProcessOwnerFromEarlierBoot(live, host)).toBe(false);
  expect(tryTakeLock(hostOf({ [lock]: live }), lock, own)).toEqual({
    kind: 'held',
    path: lock,
    owner: live,
  });
});

test('[p20] the shared Postgres server asks for the generated password instead of trusting', async () => {
  const { sharedServerSettings } = await loadLibrary();
  const credentials = { keycloakAdminPassword: 'k'.repeat(32), postgresPassword: 'p'.repeat(32) };
  expect(
    sharedServerSettings(
      'postgres',
      ['POSTGRES_HOST_AUTH_METHOD=trust', 'PGDATA=/data'],
      credentials,
    ),
  ).toEqual(['PGDATA=/data', `POSTGRES_PASSWORD=${'p'.repeat(32)}`]);
  expect(
    sharedServerSettings(
      'keycloak',
      ['KC_BOOTSTRAP_ADMIN_PASSWORD=12', 'KC_HEALTH_ENABLED=true'],
      credentials,
    ),
  ).toEqual(['KC_HEALTH_ENABLED=true', `KC_BOOTSTRAP_ADMIN_PASSWORD=${'k'.repeat(32)}`]);
});

test('[p20] a state file that is not a target state is refused naming it', async () => {
  const { readTargetState, servicesNamespaceIn } = await loadLibrary();
  const names = servicesNamespaceIn('/state');
  const path = '/state/puni-services/test-services-local.json';
  expect(readTargetState(hostOf(), names, 'local')).toBeUndefined();
  const credentials = { keycloakAdminPassword: 'k', postgresPassword: 'p' };
  const another = JSON.stringify({ target: 'm4', credentials, services: {} });
  for (const text of ['{', '{"target":"local"}', another]) {
    assert.throws(() => readTargetState(hostOf({ [path]: text }), names, 'local'), naming(path));
  }
  const own = JSON.stringify({ target: 'local', credentials, services: {} });
  expect(readTargetState(hostOf({ [path]: own }), names, 'local')).toEqual({
    target: 'local',
    credentials,
    services: {},
  });
});
