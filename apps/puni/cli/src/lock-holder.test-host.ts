import { createNodeFileSystem } from '@puni-monorepo/shared-adapters';

createNodeFileSystem().withLock(process.argv[2] ?? '', () => {
  process.stdout.write('held');
  Bun.sleepSync(60_000);
});
