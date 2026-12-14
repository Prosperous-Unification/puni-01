import { describeCause } from '@puni-monorepo/shared-failures';
import { composeAuth } from './composition';

try {
  const { http, port } = await composeAuth(process.env);
  // Elysia lets processes share a port by default, so a second auth would answer unseen.
  http.listen({ port, reusePort: false });
  process.stdout.write(`auth: listening on port ${String(http.server?.port)}\n`);
} catch (cause) {
  process.stderr.write(`auth cannot start: ${describeCause(cause)}\n`);
  process.exitCode = 1;
}
