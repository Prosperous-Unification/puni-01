import { causeList, describeCause } from '@puni-monorepo/shared-failures';
import type {
  PuniClock,
  PuniFileSystem,
  PuniIds,
  PuniProcessRunner,
  PuniTestServiceHost,
} from '@puni-monorepo/shared-ports';
import {
  dropLease,
  endLeaseLockHold,
  endLeaseLockHoldWithThisProcess,
  endGoneLeaseLockHolds,
  holdLeaseLock,
  isProcessOwnerFromEarlierBoot,
  isProcessOwnerGone,
  isLeaseLockHeldBy,
  leaseHoldingOf,
  listLeasesWhileLockHeld,
  newLeaseLockHolder,
  readProcessOwner,
  type PuniLeaseServer,
  type PuniServiceTarget,
} from '@puni-monorepo/shared-test-services';
import { PuniLeaseLockUntaken, PuniServiceLeasesLive } from './failures';

/**
 * How long each wait of a services command lasts and how often it asks again: for the target's
 * lock a live holder keeps (an up holds it through its image pulls and health waits), for a
 * started service to answer, and for the session that holds lease takes off to take its lock,
 * which it keeps until the removal ends it.
 */
export const testServiceWaits = {
  targetLock: { limitMs: 15 * 60_000, everyMs: 1_000 },
  answer: { limitMs: 5 * 60_000, everyMs: 1_000 },
  leaseLock: { limitMs: 60_000, everyMs: 200 },
} as const;

/** What removing Postgres under the lease lock reads and runs. */
export interface PuniPostgresRemovalHost {
  readonly processRunner: PuniProcessRunner;
  readonly fileSystem: PuniFileSystem;
  readonly clock: PuniClock;
  readonly ids: PuniIds;
  readonly testServiceHost: PuniTestServiceHost;
  readonly pause: (ms: number) => Promise<void>;
}

/** The Postgres to remove, whether live leases are dropped, and how its containers are removed. */
export interface PuniPostgresRemoval {
  readonly target: PuniServiceTarget;
  readonly server: PuniLeaseServer;
  readonly force: boolean;
  readonly removeContainers: () => Promise<readonly string[]>;
}

/** Waits until the session `holder` started has taken the lease lock, or ended without it. */
async function awaitLeaseLock(
  { processRunner, clock, pause }: PuniPostgresRemovalHost,
  server: PuniLeaseServer,
  holder: string,
  session: { readonly ended: () => string | undefined },
): Promise<void> {
  const started = clock.now().getTime();
  for (;;) {
    if (await isLeaseLockHeldBy(processRunner, server, holder)) return;
    const ended = session.ended();
    const waited = clock.now().getTime() - started;
    if (ended !== undefined || waited >= testServiceWaits.leaseLock.limitMs) {
      const reason = ended ?? `it did not take it within ${String(Math.round(waited / 1000))} s`;
      throw new PuniLeaseLockUntaken({ details: { container: server.container, reason } });
    }
    await pause(testServiceWaits.leaseLock.everyMs);
  }
}

/**
 * Removes Postgres while one psql session holds the lease lock, with no time limit, from the
 * lease check until the container is gone (which ends that session), so a lease take meanwhile
 * waits and then fails naming Postgres as down; any step after the session ended is refused. A
 * hold left by a killed earlier removal, whose process is gone, is ended first. Live leases
 * refuse it unless `force`, which drops every lease database first. Answers the containers it
 * removed and how many leases it dropped.
 */
export async function removePostgresUnderLeaseLock(
  host: PuniPostgresRemovalHost,
  { target, server, force, removeContainers }: PuniPostgresRemoval,
): Promise<{ readonly removed: readonly string[]; readonly droppedLeases: number }> {
  const { processRunner, fileSystem, clock, ids, testServiceHost } = host;
  await endGoneLeaseLockHolds(
    processRunner,
    server,
    (owner) =>
      isProcessOwnerGone(owner, fileSystem) || isProcessOwnerFromEarlierBoot(owner, fileSystem),
  );
  const holder = newLeaseLockHolder(ids);
  endLeaseLockHoldWithThisProcess(testServiceHost, server, holder);
  let ending: string | undefined;
  const session = holdLeaseLock(processRunner, server, holder, readProcessOwner(fileSystem)).then(
    (answer) => {
      ending = answer.stderr === '' ? `it exited with ${String(answer.exitCode)}` : answer.stderr;
    },
    (caught: unknown) => {
      ending = describeCause(caught);
    },
  );
  /** Refuses to go on unless Postgres answers that this removal's session still holds the lock. */
  const requireHold = async (step: string) => {
    const isHeld = ending === undefined && (await isLeaseLockHeldBy(processRunner, server, holder));
    if (isHeld) return;
    const reason = `its session ended before ${step}: ${ending ?? 'Postgres no longer lists it'}`;
    throw new PuniLeaseLockUntaken({ details: { container: server.container, reason } });
  };
  let removal: Awaited<ReturnType<typeof removePostgresUnderLeaseLock>>;
  try {
    await awaitLeaseLock(host, server, holder, { ended: () => ending });
    const leases = await listLeasesWhileLockHeld(processRunner, server);
    const now = clock.now();
    // Every unexpired lease counts, its holder gone or not: only --force may remove its database.
    const live = leases.filter(
      (lease) => (leaseHoldingOf(lease)?.expires.getTime() ?? 0) > now.getTime(),
    ).length;
    if (live > 0 && !force) {
      throw new PuniServiceLeasesLive({ details: { count: live, target: target.name } });
    }
    const dropped = force ? leases : [];
    for (const { database } of dropped) {
      await requireHold(`dropping ${database}`);
      await dropLease(processRunner, server, database);
    }
    await requireHold('removing Postgres');
    removal = { removed: await removeContainers(), droppedLeases: dropped.length };
  } catch (caught) {
    if (ending === undefined) {
      try {
        await endLeaseLockHold(processRunner, server, holder);
      } catch (unended) {
        // The session has no time limit, so waiting for one this could not end would never end:
        // the exit helper registered above ends it once this process ends.
        throw causeList([caught, unended]);
      }
    }
    await session;
    throw caught;
  }
  // Removing the container ends the session.
  await session;
  return removal;
}
