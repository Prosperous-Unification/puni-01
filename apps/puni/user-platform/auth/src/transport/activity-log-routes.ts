import { Elysia } from 'elysia';
import {
  type PuniActivityLogQuery,
  type PuniActivityRowBody,
  readActivityLogQuery,
} from '@puni-monorepo/user-platform-contracts';
import { type PuniOrRefusal, type PuniSignedIn, readSignedIn, refuse } from './signed-in';

export interface PuniActivityLogRequests {
  readonly readSession: (headers: Headers) => Promise<PuniSignedIn | undefined>;
  readonly isTrusted: (address: string) => Promise<boolean>;
  readonly activityShownTo: (
    signedIn: PuniSignedIn,
    asked: { readonly organization: string; readonly query: PuniActivityLogQuery },
  ) => Promise<PuniOrRefusal<{ readonly activity: readonly PuniActivityRowBody[] }>>;
}

/** Auth's one route of an organization's activity log, which reads it; no route edits or deletes a row. */
export function createActivityLogRoutes(requests: PuniActivityLogRequests) {
  return new Elysia().get(
    '/organizations/:organization/activity-log',
    async ({ request, params: { organization } }) => {
      const reading = await readSignedIn(request, requests);
      if ('refusal' in reading) return refuse(reading.refusal);
      const { value, problem } = readActivityLogQuery(new URL(request.url).searchParams);
      if (value === undefined) {
        return refuse({ error: 'invalid-request', error_description: problem });
      }
      const answer = await requests.activityShownTo(reading.signedIn, {
        organization,
        query: value,
      });
      return 'refusal' in answer ? refuse(answer.refusal) : Response.json(answer.activity);
    },
  );
}
