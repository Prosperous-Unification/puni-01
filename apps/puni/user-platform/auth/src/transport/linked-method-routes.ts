import { Elysia } from 'elysia';
import type { PuniUnlinkedBody } from '@puni-monorepo/user-platform-contracts';
import { type PuniOrRefusal, type PuniSignedIn, readSignedIn, refuse } from './signed-in';

export interface PuniLinkedMethodRequests {
  readonly readSession: (headers: Headers) => Promise<PuniSignedIn | undefined>;
  readonly isTrusted: (address: string) => Promise<boolean>;
  readonly unlinkMethod: (
    signedIn: PuniSignedIn,
    method: string,
  ) => Promise<PuniOrRefusal<PuniUnlinkedBody>>;
}

/** Unlinks an account `/list-accounts` lists, in place of better-auth's disabled route. */
export function createLinkedMethodRoutes(methods: PuniLinkedMethodRequests) {
  return new Elysia().delete(
    '/linked-methods/:method',
    async ({ request, params }) => {
      const reading = await readSignedIn(request, methods);
      if ('refusal' in reading) return refuse(reading.refusal);
      const answer = await methods.unlinkMethod(reading.signedIn, params.method);
      return 'refusal' in answer ? refuse(answer.refusal) : Response.json(answer);
    },
    { parse: 'none' },
  );
}
