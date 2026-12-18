import { describeCause } from '@puni-monorepo/shared-failures';
import { createSystemDnsResolver } from '@puni-monorepo/user-platform-dns';
import { installSafeFetch } from '@puni-monorepo/user-platform-outbound';
import { composeAuth } from './composition';
import { logFailure } from './log-failure';

const dayMs = 86_400_000;

try {
  const outbound = { dnsResolver: createSystemDnsResolver() };
  // better-auth and its plugins fetch with the global one.
  installSafeFetch(outbound);
  const {
    http,
    port,
    checkDomains,
    removeEndedCounters,
    sendGraceReminders,
    endExpiredDelegations,
    warnExpiringCertificates,
    pruneFeedEvents,
  } = await composeAuth(process.env, outbound);
  // Elysia lets processes share a port by default, so a second auth would answer unseen.
  http.listen({ port, reusePort: false });
  // Once auth serves, so that one that cannot start ends; a failed day is logged, and the next
  // day checks every verified domain again.
  setInterval(() => {
    checkDomains().catch((cause: unknown) => {
      logFailure('the daily check of verified domains failed', cause);
    });
    removeEndedCounters().catch((cause: unknown) => {
      logFailure('the daily removal of ended rate counters failed', cause);
    });
    sendGraceReminders().catch((cause: unknown) => {
      logFailure('the daily reminders of grace dates failed', cause);
    });
    endExpiredDelegations().catch((cause: unknown) => {
      logFailure('the daily revocation of delegations past their end failed', cause);
    });
    warnExpiringCertificates().catch((cause: unknown) => {
      logFailure('the daily warnings of ending signing certificates failed', cause);
    });
    pruneFeedEvents().catch((cause: unknown) => {
      logFailure("the daily pruning of the event feed's old events failed", cause);
    });
  }, dayMs).unref();
  process.stdout.write(`auth: listening on port ${String(http.server?.port)}\n`);
} catch (cause) {
  process.stderr.write(`auth cannot start: ${describeCause(cause)}\n`);
  process.exitCode = 1;
}
