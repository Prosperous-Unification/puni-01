import { afterAll, expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import type { PuniProcessRunner } from '@puni-monorepo/shared-ports';
import {
  endGoneLeaseLockHolds,
  localTarget,
  readProcessOwner,
  type PuniServiceTarget,
} from '@puni-monorepo/shared-test-services';
import { nodeHostModule } from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import { removePostgresUnderLeaseLock } from './postgres-removal.resource';

const host = DiBag.createBuilder().withInstalledModules([nodeHostModule]).buildContainer();
const files = host.resolve('fileSystem');
afterAll(async () => {
  await host.close();
});

const target: PuniServiceTarget = { kind: 'local', name: localTarget };
const server = { target, container: 'puni-services-local-postgres', url: new URL('postgres://x') };

/**
 * A docker whose lock sessions behave as Postgres's do, a thousand times faster: `pg_sleep(N)`
 * lasts N ms, a hold ends when its backend is terminated, and pg_locks answers whether a hold
 * is in force now. `onDrop` runs as a lease is dropped.
 */
function createLockingDocker(onDrop: () => void = () => undefined) {
  const holds = new Map<string, string>();
  const runAwaited: PuniProcessRunner['runAwaited'] = async (argv) => {
    const text = argv.join(' ');
    const holder = argv.find((arg) => arg.startsWith('PGAPPNAME='))?.slice('PGAPPNAME='.length);
    let stdout = '';
    if (holder !== undefined && text.includes('pg_sleep')) {
      holds.set(holder, text);
      const isLooping = text.includes('LOOP');
      do {
        const ms = Number(/pg_sleep\((\d+)\)/u.exec(text)?.[1]);
        const end = Date.now() + ms;
        while (holds.has(holder) && Date.now() < end) await Bun.sleep(5);
      } while (isLooping && holds.has(holder));
      holds.delete(holder);
    } else if (text.includes('pg_locks')) {
      stdout = holds.size > 0 ? 't' : 'f';
    } else if (text.includes("LIKE 'puni-lease-hold-%'")) {
      stdout = JSON.stringify([...holds].map(([name, query]) => ({ holder: name, query })));
    } else if (text.includes('json_agg')) {
      // One expired lease, which force drops.
      const comment = JSON.stringify({ owner: 'gone 1 2', expires: new Date(0).toISOString() });
      stdout = JSON.stringify([{ database: `puni_lease_${'0'.repeat(32)}`, comment }]);
    } else if (text.includes('DROP DATABASE')) {
      onDrop();
    } else if (text.includes('pg_terminate_backend')) {
      for (const name of holds.keys()) if (text.includes(`'${name}'`)) holds.delete(name);
    }
    return { kind: 'exited', exitCode: 0, stdout, stderr: '' };
  };
  return { holds, processRunner: { runAwaited } as unknown as PuniProcessRunner };
}

const removalHost = (processRunner: PuniProcessRunner) => ({
  processRunner,
  fileSystem: files,
  clock: { now: () => new Date() } as never,
  ids: { unique: () => crypto.randomUUID() } as never,
  testServiceHost: { releaseWithThisProcess: () => undefined } as never,
  pause: (ms: number) => Bun.sleep(ms),
});

test('[p20] the lease lock is held from the lease check until a removal of any length ends', async () => {
  const { holds, processRunner } = createLockingDocker();
  const heldThrough: boolean[] = [];
  await removePostgresUnderLeaseLock(removalHost(processRunner), {
    target,
    server,
    force: true,
    removeContainers: async () => {
      heldThrough.push(holds.size > 0);
      // Longer than ten minutes of the hold at this docker's speed, as a slow removal can be.
      await Bun.sleep(1500);
      heldThrough.push(holds.size > 0);
      holds.clear();
      return [server.container];
    },
  });
  expect(heldThrough).toEqual([true, true]);
}, 10_000);

test('[p20] a lock session that ends mid-removal stops it before Postgres is removed', async () => {
  const { holds, processRunner } = createLockingDocker(() => {
    holds.clear();
  });
  let isRemoved = false;
  await assert.rejects(
    removePostgresUnderLeaseLock(removalHost(processRunner), {
      target,
      server,
      force: true,
      removeContainers: () => {
        isRemoved = true;
        return Promise.resolve([]);
      },
    }),
    /its session ended before removing Postgres/u,
  );
  expect(isRemoved).toBe(false);
}, 10_000);

test('[p20] a failed removal whose hold cannot be ended fails naming both, not waiting', async () => {
  const { holds, processRunner } = createLockingDocker();
  const refusingTermination: PuniProcessRunner = {
    ...processRunner,
    runAwaited: (argv, options) =>
      argv.join(' ').includes('pg_terminate_backend')
        ? Promise.resolve({ kind: 'exited', exitCode: 1, stdout: '', stderr: 'psql: refused' })
        : processRunner.runAwaited(argv, options),
  };
  await assert.rejects(
    removePostgresUnderLeaseLock(removalHost(refusingTermination), {
      target,
      server,
      force: true,
      removeContainers: () => Promise.reject(new Error('docker rm failed')),
    }),
    (caught: unknown) => {
      assert.ok(caught instanceof AggregateError);
      const [removal, ending] = caught.errors as unknown[];
      assert.match(String(removal), /docker rm failed/u);
      assert.match(String(ending), /end the lease lock hold/u);
      return true;
    },
  );
  // The hold is left for the exit helper, which ends it once this process ends.
  expect(holds.size).toBe(1);
  holds.clear();
}, 10_000);

test('[p20] a hold whose process is gone is ended, and a live one is kept', async () => {
  const { holds, processRunner } = createLockingDocker();
  const live = `/* puni-lease-hold-owner: ${readProcessOwner(files)} */`;
  holds.set('puni-lease-hold-live', live);
  holds.set('puni-lease-hold-gone', '/* puni-lease-hold-owner: gone 1 2 */');
  const ended = await endGoneLeaseLockHolds(processRunner, server, (owner) => owner === 'gone 1 2');
  expect(ended).toEqual(['puni-lease-hold-gone']);
  expect([...holds.keys()]).toEqual(['puni-lease-hold-live']);
});
