import type {
  PuniLinkPromptBody,
  PuniRolloutBody,
  PuniRolloutMove,
} from '@puni-monorepo/user-platform-contracts';
import { askOwnRoute } from '../reauthentication/ask-own-route';

const ofOrganization = (organization: string, rest = '') =>
  `/organizations/${encodeURIComponent(organization)}${rest}`;

export const rolloutOf = (organization: string) =>
  askOwnRoute<PuniRolloutBody>('GET', ofOrganization(organization, '/rollout'));

export const moveRollout = (organization: string, state: PuniRolloutMove['state']) =>
  askOwnRoute<PuniRolloutBody>('PUT', ofOrganization(organization, '/rollout'), {
    body: { state },
  });

/** `null` clears it. */
export const setGraceDate = (organization: string, graceDate: string | null) =>
  askOwnRoute<PuniRolloutBody>('PUT', ofOrganization(organization, '/rollout/grace-date'), {
    body: { graceDate },
  });

/** Starts an SSO sign-in through `connection`, which makes a new session, back at `returnAddress`. */
export const startSsoSignIn = (connection: string, returnAddress: string) =>
  askOwnRoute<{ readonly url: string }>(
    'POST',
    `/sso-connections/${encodeURIComponent(connection)}/sign-ins`,
    { body: { callbackUrl: returnAddress, errorUrl: returnAddress } },
  );

export const linkPromptsOfSession = () =>
  askOwnRoute<readonly PuniLinkPromptBody[]>('GET', '/link-prompts');

export const postponeLinkPrompt = (organization: string) =>
  askOwnRoute<{ readonly postponedAt: string }>(
    'POST',
    ofOrganization(organization, '/link-prompt/postponement'),
  );

export const startPromptedLink = (
  organization: string,
  addresses: { readonly callbackUrl: string; readonly errorUrl: string },
) =>
  askOwnRoute<{ readonly url: string }>(
    'POST',
    ofOrganization(organization, '/link-prompt/links'),
    { body: addresses },
  );
