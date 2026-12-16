import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { problemOf } from './problem-text';

type PuniActorBody =
  | { readonly kind: 'person' | 'scim-connection'; readonly id: string }
  | { readonly kind: 'system' };

const actorFilter = type(/^(?:person|scim-connection):.+$|^system$/u)
  .describe('person:<id>, scim-connection:<id> or system')
  .pipe((named): PuniActorBody => {
    if (named === 'system') return { kind: 'system' };
    const [kind, ...id] = named.split(':');
    return { kind: kind === 'person' ? 'person' : 'scim-connection', id: id.join(':') };
  });

/** A name the reader does not know is refused, so that a mistyped filter shows no unfiltered log. */
const activityLogQuery = type({
  '+': 'reject',
  'action?': 'string > 0',
  'actor?': actorFilter,
  'from?': 'string.date.iso.parse',
  'to?': 'string.date.iso.parse',
});

export type PuniActivityLogQuery = typeof activityLogQuery.infer;

/** `from` is the first time shown, `to` the first one after them. */
export function readActivityLogQuery(
  received: URLSearchParams,
): PuniValueOrProblem<PuniActivityLogQuery> {
  const query = activityLogQuery(Object.fromEntries(received));
  return query instanceof type.errors ? { problem: problemOf(query) } : { value: query };
}

/** A row of the activity log as its reader answers it, without the organization it was asked of. */
export interface PuniActivityRowBody {
  readonly actor: PuniActorBody;
  readonly session?: string | undefined;
  readonly action: string;
  readonly target: string;
  readonly summary: string;
  readonly at: string;
}

export interface PuniCertificateStatusBody {
  readonly connection: string;
  readonly status: 'healthy' | 'expiring' | 'failing';
  readonly certificates: readonly {
    readonly fingerprint: string;
    readonly notAfter: string;
    readonly status: 'valid' | 'expiring' | 'expired';
  }[];
}
