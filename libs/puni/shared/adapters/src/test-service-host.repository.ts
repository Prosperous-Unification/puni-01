import type { PuniServiceAnswer, PuniTestServiceHost } from '@puni-monorepo/shared-ports';
import { describeCause } from '@puni-monorepo/shared-failures';

// The helper reads its stdin, whose only writer is this process, so it reaches the end of it
// once this process is gone; then it runs the argv it was given.
const runOnceStdinCloses = 'cat > /dev/null; exec "$@"';

/** How long one request may take before it counts as unanswered. */
const askLimitSeconds = 5;

const answered: PuniServiceAnswer = { kind: 'answered' };

async function askPostgres(url: URL): Promise<PuniServiceAnswer> {
  const sql = new Bun.SQL({ url: url.href, max: 1, connectionTimeout: askLimitSeconds });
  try {
    await sql.connect();
    return answered;
  } catch (cause) {
    return { kind: 'unanswered', reason: describeCause(cause) };
  } finally {
    await sql.close();
  }
}

async function askKeycloak(url: URL): Promise<PuniServiceAnswer> {
  const realm = new URL('/realms/master', url.origin);
  try {
    const response = await fetch(realm, { signal: AbortSignal.timeout(askLimitSeconds * 1000) });
    await response.body?.cancel();
    return response.ok
      ? answered
      : { kind: 'unanswered', reason: `GET ${realm.href} answered ${String(response.status)}` };
  } catch (cause) {
    return { kind: 'unanswered', reason: describeCause(cause) };
  }
}

export function createTestServiceHost(): PuniTestServiceHost {
  return {
    releaseWithThisProcess(argv) {
      Bun.spawn(['sh', '-c', runOnceStdinCloses, 'sh', ...argv], {
        cwd: '/',
        stdin: 'pipe',
        stdout: 'ignore',
        stderr: 'ignore',
        detached: true,
      }).unref();
    },
    ask: (service, url) => (service === 'postgres' ? askPostgres(url) : askKeycloak(url)),
    digest: (text) => new Bun.CryptoHasher('sha256').update(text).digest('hex'),
  };
}
