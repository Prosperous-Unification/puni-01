import { describeCause } from '@puni-monorepo/shared-failures';
import { createSystemDnsResolver } from '@puni-monorepo/user-platform-dns';
import { installSafeFetch } from '@puni-monorepo/user-platform-outbound';
import { composeAuth } from './composition';

try {
  const outbound = { dnsResolver: createSystemDnsResolver() };
  // better-auth and its plugins fetch with the global one.
  installSafeFetch(outbound);
  const { http, port } = await composeAuth(process.env, outbound);
  // Elysia lets processes share a port by default, so a second auth would answer unseen.
  http.listen({ port, reusePort: false });
  process.stdout.write(`auth: listening on port ${String(http.server?.port)}\n`);
} catch (cause) {
  process.stderr.write(`auth cannot start: ${describeCause(cause)}\n`);
  process.exitCode = 1;
}
