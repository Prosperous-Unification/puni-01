import { describeCause } from '@puni-monorepo/shared-failures';
import { composeGateway } from './composition';

try {
  const { http, port, startFeed, startBackstop } = await composeGateway(process.env);
  startBackstop();
  // A socket admitted before the feed's first stream opened could miss an event committed meanwhile.
  await startFeed().opened;
  // Elysia lets processes share a port by default, so a second gateway would answer unseen.
  http.listen({ port, reusePort: false });
  process.stdout.write(`gw: listening on port ${String(http.server?.port)}\n`);
} catch (cause) {
  process.stderr.write(`gw cannot start: ${describeCause(cause)}\n`);
  process.exitCode = 1;
}
