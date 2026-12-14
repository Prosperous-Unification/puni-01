import { promises } from 'node:dns';
import { errnoOf } from '@puni-monorepo/shared-failures';
import type { PuniDnsAnswer, PuniDnsResolver } from '@puni-monorepo/user-platform-ports';

const missingCodes = ['ENOTFOUND', 'ENODATA'];

async function readRecords(query: Promise<readonly string[]>): Promise<readonly string[]> {
  try {
    return await query;
  } catch (cause) {
    if (missingCodes.includes(errnoOf(cause) ?? '')) return [];
    throw cause;
  }
}

function answerOf(records: readonly string[]): PuniDnsAnswer {
  return records.length === 0 ? { outcome: 'missing' } : { outcome: 'found', records };
}

/** The longest string a TXT record holds; a longer text is split into parts of this length. */
const txtPartBytes = 255;

/** Bun gives each part of a TXT record as a record of its own, so a full part is joined to the next. */
function joinTxtParts(records: readonly (readonly string[])[]): readonly string[] {
  const joined: string[] = [];
  let continues = false;
  for (const part of records.flat()) {
    joined.push(continues ? `${joined.pop() ?? ''}${part}` : part);
    continues = Buffer.byteLength(part) === txtPartBytes;
  }
  return joined;
}

/**
 * Asks DNS itself, not the host's `lookup`, which in Bun reports a name server it cannot reach as a
 * missing name.
 */
export function createSystemDnsResolver(
  queries: Pick<typeof promises, 'resolve4' | 'resolve6' | 'resolveTxt'> = promises,
): PuniDnsResolver {
  return {
    async txt(name) {
      return answerOf(await readRecords(queries.resolveTxt(name).then(joinTxtParts)));
    },
    async resolve(host) {
      const addresses = await Promise.all([
        readRecords(queries.resolve4(host)),
        readRecords(queries.resolve6(host)),
      ]);
      return answerOf(addresses.flat());
    },
  };
}
