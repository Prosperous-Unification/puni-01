import { describeCause } from '@puni-monorepo/shared-failures';
import { composeGateway } from './composition';

try {
  const { http, port } = await composeGateway(process.env);
  // Elysia lets processes share a port by default, so a second gateway would answer unseen.
  http.listen({ port, reusePort: false });
  process.stdout.write(`gw: listening on port ${String(http.server?.port)}\n`);
} catch (cause) {
  process.stderr.write(`gw cannot start: ${describeCause(cause)}\n`);
  process.exitCode = 1;
}
