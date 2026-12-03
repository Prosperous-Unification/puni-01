import { createNodeFileSystem } from '@puni-monorepo/shared-adapters';

/** A process that takes the lock its argument names, says so, and holds it until it is killed. */
createNodeFileSystem().withLock(process.argv[2] ?? '', () => {
  process.stdout.write('held');
  Bun.sleepSync(60_000);
});
