import type {
  PuniConsentOptionsBody,
  PuniDcrSettingBody,
  PuniNamedErrorBody,
  PuniTokenRequest,
  PuniTokenResponseBody,
} from '@puni-monorepo/user-platform-contracts';
import { maySetDcrSetting } from '@puni-monorepo/user-platform-domain';
import type {
  PuniAgentRepository,
  PuniClock,
  PuniDcrSetting,
  PuniDcrSettingRepository,
  PuniLockPort,
  PuniMembershipRepository,
  PuniOrganizationRepository,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import { consentRefusalOf, type PuniConsentGuardPorts } from './consent-choice';
import { PuniTokenRefused } from './failures';
import { redeemAuthorizationCode } from './refresh-families';
import { refuse } from './refusal';

type PuniRedemptionContext = Parameters<typeof redeemAuthorizationCode>[0];

/** Takes each key once in a transaction, so that what a caller holds already is not asked again. */
function lockingOnce(locks: PuniLockPort): PuniLockPort {
  const held = new Set<string>();
  return {
    async lock(key) {
      if (held.has(key)) return;
      held.add(key);
      await locks.lock(key);
    },
  };
}

type PuniRedeemed =
  { readonly token: PuniTokenResponseBody } | { readonly refusal: PuniNamedErrorBody };

/** The redemption's answer as a value, so that what it kept, as a replay's revocation, commits. */
async function redeemedBy(
  context: PuniRedemptionContext,
  request: PuniTokenRequest,
): Promise<PuniRedeemed> {
  try {
    return { token: await redeemAuthorizationCode(context, request) };
  } catch (cause) {
    if (cause instanceof PuniTokenRefused) return { refusal: cause.details };
    throw cause;
  }
}

/** A refusal of the consent page, as the token endpoint answers one. */
const completionRefusalOf = ({ error_description: why }: PuniNamedErrorBody) => ({
  error: 'invalid_grant',
  error_description: `the consent can no longer be completed: ${why}`,
});

/**
 * Redeems an authorization code of auth's consent page: in one transaction, the person's pending
 * choice becomes its agent, where that is new or the implicit agent of the person, client and
 * organization, and its delegation. It takes organization:<id>, then session:<id> of the session
 * that consented, before it reads the choice again and judges it by `consentRefusalOf`: whether
 * that session still lives, the membership, the organization's enforcement and DCR setting, and
 * the agent. The redemption goes on under them and takes code:<hash>, then the grant tree. A reset
 * takes organization:<id> first, so a code it overtakes finds its session gone, and a delegation
 * made first is among those it revokes. A code that names no choice, or one spent, is redeemed as
 * any other, where a second use is a replay.
 */
export async function completeConsent(
  context: PuniRedemptionContext & PuniConsentGuardPorts,
  request: PuniTokenRequest,
): Promise<PuniTokenResponseBody> {
  const code =
    request.code === undefined ? undefined : await context.authorizationCodes.byCode(request.code);
  const reference = code?.consentReference;
  const choice = reference && (await context.consentChoices.byId(reference));
  if (code === undefined || !choice) return redeemAuthorizationCode(context, request);
  const outcome = await context.transactionRunner.run(async (): Promise<PuniRedeemed> => {
    const locks = lockingOnce(context.locks);
    await locks.lock(`organization:${choice.organization}`);
    await locks.lock(`session:${choice.session}`);
    if ((await context.consentChoices.byId(choice.id))?.state === 'pending') {
      const refusal = await consentRefusalOf(context, { ...choice, client: code.client });
      if (refusal !== undefined) return { refusal: completionRefusalOf(refusal) };
    }
    return redeemedBy({ ...context, locks }, request);
  });
  if ('refusal' in outcome) return refuse(outcome.refusal.error, outcome.refusal.error_description);
  return outcome.token;
}

export interface PuniConsentOptionPorts {
  readonly memberships: Pick<PuniMembershipRepository, 'ofPerson'>;
  readonly organizations: Pick<PuniOrganizationRepository, 'byId'>;
  readonly agents: Pick<PuniAgentRepository, 'ownedBy'>;
}

/** The consent page's organization picker: the person's organizations and their agents there. */
export async function consentOptionsOf(
  ports: PuniConsentOptionPorts,
  { person }: { readonly person: string },
): Promise<PuniConsentOptionsBody> {
  const organizations = [];
  for (const { organization } of await ports.memberships.ofPerson(person)) {
    const found = await ports.organizations.byId(organization);
    if (found === undefined) continue;
    const owned = await ports.agents.ownedBy({ person, organization });
    const agents = owned
      .filter(({ implicitFor }) => !implicitFor)
      .map(({ id, name }) => ({ id, name }));
    organizations.push({ id: found.id, name: found.name, agents });
  }
  return { organizations };
}

export interface PuniDcrSettingPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly clock: PuniClock;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey'>;
  readonly organizations: Pick<PuniOrganizationRepository, 'addActivity'>;
  readonly dcrSettings: PuniDcrSettingRepository;
}

const notPermitted: PuniNamedErrorBody = {
  error: 'not-permitted',
  error_description: 'your role in the organization does not permit this',
};

/**
 * Sets whether the organization's members consent to clients that registered themselves, by its
 * owner or an admin, and logs the change in the same transaction. It takes organization:<id>, under
 * which consent reads the setting.
 */
export function setDcrSetting(
  ports: PuniDcrSettingPorts,
  asked: {
    readonly organization: string;
    readonly person: string;
    readonly session: string;
    readonly dcr: PuniDcrSetting;
  },
): Promise<{ readonly setting: PuniDcrSettingBody } | { readonly refusal: PuniNamedErrorBody }> {
  const { organization, person, session, dcr } = asked;
  return ports.transactionRunner.run(async () => {
    await ports.locks.lock(`organization:${organization}`);
    const role = (await ports.memberships.byKey({ organization, person }))?.role;
    const before = await ports.dcrSettings.dcrSettingOf(organization);
    if (!maySetDcrSetting(role) || before === undefined) return { refusal: notPermitted };
    await ports.dcrSettings.saveDcrSetting({ organization, dcr });
    await ports.organizations.addActivity({
      organization,
      actor: { kind: 'person', id: person },
      session,
      action: 'dcr-setting.set',
      target: `organization:${organization}`,
      summary: `set dynamic client registration from ${before} to ${dcr}`,
      at: ports.clock.now(),
    });
    return { setting: { dcr } };
  });
}
