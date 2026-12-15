import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { type } from 'arktype';
import { type DBAdapter, getCurrentAdapter } from 'better-auth';
import type { PuniGrantId } from '@puni-monorepo/user-platform-domain';
import type {
  PuniGrantFamilyRepository,
  PuniRefreshFamily,
  PuniRefreshTokenRepository,
} from '@puni-monorepo/user-platform-ports';
import { PuniStoredRowMissing } from '../failures';
import { optionalText, storedTableOf } from './stored-table';

const familyRow = type({
  '+': 'delete',
  id: 'string',
  grant: type('string').narrow(
    (id, context): id is PuniGrantId => id.startsWith('grant_') || context.mustBe('a grant id'),
  ),
  keyThumbprint: optionalText,
  codeHash: optionalText,
  state: "'active' | 'revoked'",
});
const tokenRow = type({
  '+': 'delete',
  family: 'string',
  spentAt: type('Date | null').pipe((at) => at ?? undefined),
});

/** A refresh token opens nothing from a copy of the table: rows hold its SHA-256 alone. */
function digestOf(token: string): string {
  return createHash('sha256').update(token).digest('base64url');
}

/** Refresh families and their tokens, and, for introspection, the families of a grant. */
export function createRefreshTokenRepository({
  authAdapter,
}: {
  readonly authAdapter: DBAdapter;
}): PuniRefreshTokenRepository & PuniGrantFamilyRepository {
  const families = storedTableOf({ authAdapter, table: 'refresh_family', readRow: familyRow });
  const tokens = storedTableOf({ authAdapter, table: 'refresh_token', readRow: tokenRow });
  return {
    async addFamily({ grant, keyThumbprint, codeHash }) {
      const family: PuniRefreshFamily = {
        id: `family_${randomUUID()}`,
        grant,
        keyThumbprint,
        codeHash,
        state: 'active',
      };
      await families.add({ ...family });
      return family;
    },
    async issue(family, expiresAt) {
      const token = randomBytes(32).toString('base64url');
      await tokens.add({ id: randomUUID(), family, hash: digestOf(token), expiresAt });
      return token;
    },
    async spend(token, at) {
      const hash = digestOf(token);
      const adapter = await getCurrentAdapter(authAdapter);
      const spent = await adapter.updateMany({
        model: 'refresh_token',
        where: [
          { field: 'hash', value: hash },
          { field: 'spentAt', value: null },
          { field: 'expiresAt', operator: 'gt', value: at },
        ],
        update: { spentAt: at },
      });
      if (spent === 0) return undefined;
      const row = await tokens.find({ hash });
      return row === undefined ? undefined : families.find({ id: row.family });
    },
    async stateOf(token) {
      const row = await tokens.find({ hash: digestOf(token) });
      if (row === undefined) return undefined;
      const family = await families.find({ id: row.family });
      if (family === undefined) {
        throw new PuniStoredRowMissing({
          details: { table: 'refresh_family', key: { id: row.family } },
        });
      }
      return { family, spentAt: row.spentAt };
    },
    familiesOfCode: (codeHash) => families.list({ codeHash }),
    familiesOfGrant: (grant) => families.list({ grant }),
    async revokeFamily(family) {
      await families.replaceMatching({ id: family }, { state: 'revoked' });
    },
    async revokeFamiliesOfKey({ grant, keyThumbprint }) {
      await families.replaceMatching({ grant, keyThumbprint }, { state: 'revoked' });
    },
    async revokeFamiliesOfGrants(grants) {
      if (grants.length === 0) return;
      await families.replaceMatching({ grant: grants }, { state: 'revoked' });
    },
  };
}
