import { randomBytes } from 'node:crypto';
import { type } from 'arktype';
import { isAPIError } from 'better-auth/api';
import type {
  PuniNamedErrorBody,
  PuniRecoveryRequest,
} from '@puni-monorepo/user-platform-contracts';
import {
  enforcedSelectionRefusal,
  openRecovery,
  ownerPasskeyLossRefusal,
  type PuniEnforcementPorts,
  type PuniRecoveryPorts,
  selfGrantRefusal,
  turnOffEnforcement,
  turnOnEnforcement,
} from '@puni-monorepo/user-platform-identity';
import { revokeGrants } from '@puni-monorepo/user-platform-organizations';
import {
  type PuniGrant,
  recoveryConfirmationLifetimeMs,
} from '@puni-monorepo/user-platform-domain';
import type { PuniEmailSender, PuniSignInCounter } from '@puni-monorepo/user-platform-ports';
import type { PuniAuth } from './better-auth';
import { PuniPasskeySignInUnread } from './failures';
import { pluginRefusalOf } from './passkey-requests';
import { readSessionOf } from './sso-requests';
import { signInForRecovery } from './sso-enforcement';
import { answerOwnRoute } from './sso-round-trip';
import {
  createEnforcementRoutes,
  type PuniEnforcementRequests,
} from './transport/enforcement-routes';

type PuniEnforcementRequestPorts = Omit<PuniEnforcementPorts, 'revokeGrants'> &
  PuniRecoveryPorts &
  Parameters<typeof revokeGrants>[0] & {
    readonly emailSender: Pick<PuniEmailSender, 'send'>;
    readonly signInCounter: Pick<PuniSignInCounter, 'read'>;
  };

const confirmationKeyOf = (token: string) => `puni-recovery:${token}`;

const confirmationRecord = type('string.json.parse').to({
  organization: 'string',
  person: 'string',
  session: 'string',
});

const linkUnknown: PuniNamedErrorBody = {
  error: 'recovery-link-unknown',
  error_description:
    'this link was not mailed for a recovery begun in this session, is spent or too old: begin the recovery again',
};

const signedInSession = type({
  session: { id: 'string' },
  user: { id: 'string', email: 'string' },
});

/** The plugin's passkey sign-in, which answers a refusal as one and rejects with a failure. */
async function signInByPasskey(
  auth: PuniAuth,
  organization: string,
  asked: {
    readonly response: PuniRecoveryRequest['response'];
    readonly headers: Headers;
    readonly signInNumber: number;
  },
) {
  const { response, headers } = asked;
  try {
    const answer = await answerOwnRoute(asked, () =>
      signInForRecovery(organization, () =>
        auth.api.verifyPasskeyAuthentication({
          headers,
          body: { response },
          returnHeaders: true,
        }),
      ),
    );
    const read = signedInSession(answer.response);
    if (read instanceof type.errors) {
      throw new PuniPasskeySignInUnread({ details: { problem: read.summary } });
    }
    return { signedIn: read, cookies: answer.headers.getSetCookie() };
  } catch (cause) {
    if (!isAPIError(cause) || cause.statusCode >= 500) throw cause;
    return { refusal: pluginRefusalOf(cause.body, cause.message), status: cause.statusCode };
  }
}

/**
 * What auth's routes of enforcement ask. A recovery begins with the owner's passkey sign-in, which
 * the enforcement of their domain lets through for it alone, and a link mailed to their address;
 * opening that link in the session the sign-in made opens the recovery.
 */
function enforcementRequestsOf(
  auth: PuniAuth,
  url: string,
  ports: PuniEnforcementRequestPorts,
): PuniEnforcementRequests {
  // Grants revoked as a membership change revokes them, which identity may not call itself.
  const enforcing = {
    ...ports,
    revokeGrants: (roots: readonly PuniGrant[]) => revokeGrants(ports, roots),
  };
  return {
    isTrusted: async (address) =>
      (await auth.$context).isTrustedOrigin(address, { allowRelativePaths: true }),
    async readSession(headers) {
      const found = await readSessionOf(auth, headers);
      return found && { person: found.person, session: found.id, headers };
    },
    turnOnEnforcement: ({ person, session }, organization) =>
      turnOnEnforcement(enforcing, { organization, person, session }),
    turnOffEnforcement: ({ person, session }, organization) =>
      turnOffEnforcement(enforcing, { organization, person, session }),
    async startRecovery({ organization, response }, headers) {
      // Before the sign-in, so that an end of sign-ins in between is found by the number.
      const signInNumber = await ports.signInCounter.read();
      const asked = { response, headers, signInNumber };
      const signedIn = await signInByPasskey(auth, organization, asked);
      if ('refusal' in signedIn) return signedIn;
      const { session, user } = signedIn.signedIn;
      const token = randomBytes(32).toString('base64url');
      const { internalAdapter } = await auth.$context;
      await internalAdapter.createVerificationValue({
        identifier: confirmationKeyOf(token),
        value: JSON.stringify({ organization, person: user.id, session: session.id }),
        expiresAt: new Date(ports.clock.now().getTime() + recoveryConfirmationLifetimeMs),
      });
      const query = new URLSearchParams({ organization, token }).toString();
      await ports.emailSender.send({
        to: user.email,
        subject: 'Confirm the recovery of your organization',
        text: `Your passkey began a recovery of your organization's SSO settings. To open it for one hour, open this link in the browser you began it in:\n\n${url}/recovery?${query}\n\nIf you did not begin it, sign in and delete the passkey you did not use.`,
      });
      return { cookies: signedIn.cookies };
    },
    async confirmRecovery({ person, session }, { organization, token }) {
      const { internalAdapter } = await auth.$context;
      const key = confirmationKeyOf(token);
      const found = await internalAdapter.findVerificationValue(key);
      const record = found && confirmationRecord(found.value);
      const isFor =
        found !== null &&
        found.expiresAt > ports.clock.now() &&
        record !== null &&
        !(record instanceof type.errors) &&
        record.organization === organization &&
        record.person === person &&
        record.session === session;
      // Spent only by the session it was mailed for, so that no other can spend it first.
      if (!isFor || (await internalAdapter.consumeVerificationValue(key)) === null) {
        return { refusal: linkUnknown };
      }
      return openRecovery(ports, { organization, person, session });
    },
  };
}

export function enforcementRoutesOf(
  auth: PuniAuth,
  url: string,
  ports: PuniEnforcementRequestPorts,
) {
  return createEnforcementRoutes(enforcementRequestsOf(auth, url, ports));
}

/**
 * What a membership change and a selection ask of enforced SSO over the ports `portsOf` gives: a
 * selection's confinement first and then enforcement there and at the person's domain, and an
 * owner kept while they are the last with a passkey.
 */
export function enforcedMembershipGuardsOf(
  portsOf: () => Parameters<typeof selfGrantRefusal>[0] &
    Parameters<typeof enforcedSelectionRefusal>[0] &
    Parameters<typeof ownerPasskeyLossRefusal>[0],
) {
  return {
    selfGrantRefusal: async (asked: { readonly session: string; readonly organization: string }) =>
      (await selfGrantRefusal(portsOf(), asked)) ?? enforcedSelectionRefusal(portsOf(), asked),
    ownerPasskeyLossRefusal: (asked: { readonly organization: string; readonly person: string }) =>
      ownerPasskeyLossRefusal(portsOf(), asked),
  };
}
