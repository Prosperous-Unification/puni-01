import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { delegationAskedOf, delegationFields, type PuniDelegationAsked } from './delegation-asked';
import { problemOf } from './problem-text';

const consentChoiceRequest = type({
  '+': 'delete',
  /** The query oauth-provider signed and sent the consent page, as the page got it. */
  oauth_query: 'string > 0',
  ...delegationFields,
});

interface PuniConsentChoiceRequest extends PuniDelegationAsked {
  readonly oauthQuery: string;
}

export function readConsentChoiceRequest(
  received: unknown,
): PuniValueOrProblem<PuniConsentChoiceRequest> {
  const request = consentChoiceRequest(received);
  if (request instanceof type.errors) return { problem: problemOf(request) };
  const asked = delegationAskedOf(request);
  if (asked.value === undefined) return asked;
  return { value: { oauthQuery: request.oauth_query, ...asked.value } };
}

/** Where oauth-provider sends the browser next: the client's address with the code, or an error. */
export interface PuniConsentAnswerBody {
  readonly redirect: boolean;
  readonly url: string;
}
