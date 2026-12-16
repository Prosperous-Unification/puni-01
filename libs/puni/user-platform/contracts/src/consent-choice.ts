import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import {
  delegationAskedOf,
  delegationFields,
  delegationTermsOf,
  type PuniDelegationAsked,
} from './delegation-asked';
import { problemOf } from './problem-text';

const consentChoiceRequest = type({
  '+': 'delete',
  /** The query oauth-provider signed and sent the consent page, as the page got it. */
  oauth_query: 'string > 0',
  /** The third choice beside an agent and a new agent: the person's implicit agent for the client. */
  'as_themself?': 'boolean | undefined',
  ...delegationFields,
});

interface PuniConsentChoiceRequest extends PuniDelegationAsked {
  readonly oauthQuery: string;
  readonly asThemself: boolean;
}

export function readConsentChoiceRequest(
  received: unknown,
): PuniValueOrProblem<PuniConsentChoiceRequest> {
  const request = consentChoiceRequest(received);
  if (request instanceof type.errors) return { problem: problemOf(request) };
  const { oauth_query: oauthQuery, as_themself: asThemself = false } = request;
  if (!asThemself) {
    const asked = delegationAskedOf(request);
    return asked.value === undefined
      ? asked
      : { value: { oauthQuery, asThemself, ...asked.value } };
  }
  if (request.agent !== undefined || request.new_agent_name !== undefined) {
    return { problem: 'name one of agent, new_agent_name and as_themself' };
  }
  const terms = delegationTermsOf(request);
  if (terms.value === undefined) return terms;
  const agentless = { agent: undefined, newAgentName: undefined };
  return { value: { oauthQuery, asThemself, ...agentless, ...terms.value } };
}

/** Where oauth-provider sends the browser next: the client's address with the code, or an error. */
export interface PuniConsentAnswerBody {
  readonly redirect: boolean;
  readonly url: string;
}

/** The consent page's organization picker: each of the person's organizations and their agents. */
export interface PuniConsentOptionsBody {
  readonly organizations: readonly {
    readonly id: string;
    readonly name: string;
    readonly agents: readonly { readonly id: string; readonly name: string }[];
  }[];
}
