import { describeCause } from '@puni-monorepo/shared-failures';
import { readBundle } from '../build/bundle';
import { type PuniFePages, serveFe } from './server';
import { readFeSettings } from './settings';
import { watchSourcePages } from './source-pages';

async function readBuiltPages(directory: string): Promise<PuniFePages> {
  const bundle = await readBundle(directory);
  return { current: () => bundle };
}

try {
  const { port, authOrigin, pages } = readFeSettings(process.env);
  const servedPages =
    pages.mode === 'development' ? await watchSourcePages() : await readBuiltPages(pages.directory);
  const server = serveFe({ port, authOrigin, pages: servedPages });
  process.stdout.write(`fe: listening on port ${String(server.port)}\n`);
} catch (cause) {
  process.stderr.write(`fe cannot start: ${describeCause(cause)}\n`);
  process.exitCode = 1;
}
