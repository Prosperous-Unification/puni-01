import { describeCause } from '@puni-monorepo/shared-failures';
import { bundlePages, writeBundle } from './bundle';

const [directory] = process.argv.slice(2);
if (directory === undefined) {
  process.stderr.write('fe build: name the directory to write the pages to\n');
  process.exitCode = 1;
} else {
  try {
    await writeBundle(directory, await bundlePages('production'));
    process.stdout.write(`fe build: wrote the pages to ${directory}\n`);
  } catch (cause) {
    process.stderr.write(`fe build failed: ${describeCause(cause)}\n`);
    process.exitCode = 1;
  }
}
