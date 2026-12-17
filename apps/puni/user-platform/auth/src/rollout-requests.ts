import { randomUUID } from 'node:crypto';
import { isAPIError } from 'better-auth/api';
import {
  linkPromptsOf,
  moveRollout,
  postponeLinkPrompt,
  type PuniLinkStartPorts,
  type PuniReauthenticationPorts,
  type PuniRolloutPorts,
  reauthenticateByPassword,
  rolloutOverviewOf,
  setGraceDate,
  startPromptedLink,
} from '@puni-monorepo/user-platform-identity';
import {
  type PuniGraceReminderPorts,
  sendGraceReminders,
} from '@puni-monorepo/user-platform-organizations';
import type { PuniSignInCounter } from '@puni-monorepo/user-platform-ports';
import type { PuniAuth } from './better-auth';
import { readSessionOf } from './sso-requests';
import { startWithIntent } from './sso-round-trip';
import { createRolloutRoutes, type PuniRolloutRequests } from './transport/rollout-routes';

/** Whether better-auth's verify-password, disabled by HTTP, finds the password of the session's person. */
async function isPasswordOfSession(auth: PuniAuth, headers: Headers, password: string) {
  try {
    await auth.api.verifyPassword({ headers, body: { password } });
    return true;
  } catch (cause) {
    if (isAPIError(cause) && cause.statusCode < 500) return false;
    throw cause;
  }
}

type PuniRolloutRequestPorts = PuniRolloutPorts &
  PuniReauthenticationPorts &
  PuniLinkStartPorts & { readonly signInCounter: Pick<PuniSignInCounter, 'read' | 'endedOf'> };

/** What auth's routes of the guided rollout and of re-authentication ask. */
function rolloutRequestsOf(auth: PuniAuth, ports: PuniRolloutRequestPorts): PuniRolloutRequests {
  return {
    isTrusted: async (address) =>
      (await auth.$context).isTrustedOrigin(address, { allowRelativePaths: true }),
    async readSession(headers) {
      const found = await readSessionOf(auth, headers);
      return found && { person: found.person, session: found.id, headers };
    },
    rolloutOf: ({ person }, organization) => rolloutOverviewOf(ports, { organization, person }),
    moveRollout: ({ person, session }, { organization, state }) =>
      moveRollout(ports, { organization, person, session, state }),
    setGraceDate: ({ person, session }, { organization, graceDate }) =>
      setGraceDate(ports, { organization, person, session, graceDate }),
    linkPromptsOf: ({ person }) => linkPromptsOf(ports, { person }),
    postponeLinkPrompt: ({ person }, organization) =>
      postponeLinkPrompt(ports, { organization, person }),
    async startPromptedLink({ person, session, headers }, { organization, callbackUrl, errorUrl }) {
      // Read as the request begins, so that a reset after it is found by the number.
      const signInNumber = await ports.signInCounter.read();
      const asked = { id: randomUUID(), person, session, organization, signInNumber };
      try {
        const answer = await startPromptedLink(ports, asked, (intent, connection) =>
          startWithIntent(intent, () =>
            auth.api.signInSSO({
              headers,
              body: {
                providerId: connection,
                callbackURL: callbackUrl,
                errorCallbackURL: errorUrl,
              },
              returnHeaders: true,
            }),
          ),
        );
        if ('refusal' in answer) return answer;
        const { response, headers: answered } = answer.started;
        return { url: response.url, cookies: answered.getSetCookie() };
      } catch (cause) {
        if (!isAPIError(cause)) throw cause;
        const reason = `the connection signs nobody in: ${cause.message}`;
        return { refusal: { error: 'sso-connection-unusable', error_description: reason } };
      }
    },
    reauthenticate: ({ person, session, headers }, { password, ip }) =>
      reauthenticateByPassword(ports, { person, session, ip }, () =>
        isPasswordOfSession(auth, headers, password),
      ),
  };
}

/** The guided rollout over `ports`: its routes and the daily job's grace reminders. */
export function rolloutOf<Ports extends PuniRolloutRequestPorts & PuniGraceReminderPorts>(
  auth: PuniAuth,
  judgeCaller: Parameters<typeof createRolloutRoutes>[1],
  ports: Ports,
) {
  return {
    ports,
    routes: createRolloutRoutes(rolloutRequestsOf(auth, ports), judgeCaller),
    sendGraceReminders: () => sendGraceReminders(ports),
  };
}
