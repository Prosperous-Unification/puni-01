import {
  type PuniNamedErrorBody,
  type PuniTokenRequest,
  type PuniTokenResponseBody,
  sessionEnded,
} from '@puni-monorepo/user-platform-contracts';
import {
  accessCatalogue,
  isTargetOfOrganization,
  type PuniTarget,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniAgentRepository,
  PuniAuthorizationCode,
  PuniClientOriginRepository,
  PuniClock,
  PuniConsentChoice,
  PuniConsentChoiceRepository,
  PuniDcrSettingRepository,
  PuniGrantRepository,
  PuniIds,
  PuniLockPort,
  PuniMembershipRepository,
  PuniRolloutRepository,
  PuniSessionRepository,
  PuniSsoConnectionRepository,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import { redeemCode } from './authorization-code';
import { PuniImplicitAgentsUnread } from './failures';
import type { PuniGrantContext } from './grant-context';
import { refuse } from './refusal';

/** As long as oauth-provider's signed request lasts, and then the code it gives. */
const choiceSeconds = 1200;

/** What a choice is judged by, when it is written and again when its code is redeemed. */
export interface PuniConsentGuardPorts {
  readonly clock: PuniClock;
  readonly sessions: Pick<PuniSessionRepository, 'byId'>;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey'>;
  readonly agents: Pick<PuniAgentRepository, 'byId'>;
  readonly rollouts: Pick<PuniRolloutRepository, 'stateOf'>;
  readonly ssoConnections: Pick<PuniSsoConnectionRepository, 'byId'>;
  readonly clientOrigins: PuniClientOriginRepository;
  readonly dcrSettings: Pick<PuniDcrSettingRepository, 'dcrSettingOf'>;
  /** Those auth's settings name, which no organization's DCR setting refuses. */
  readonly namedClients: ReadonlySet<string>;
}

/** The guards' ports, and what writes a choice under the organization's and session's locks. */
export interface PuniConsentChoicePorts extends PuniConsentGuardPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly ids: PuniIds;
  readonly consentChoices: Pick<PuniConsentChoiceRepository, 'add' | 'removePending'>;
}

/** One of an existing `agent`, a `newAgentName` or `asThemself`, for one signed request. */
export interface PuniConsentChoiceAsked {
  readonly person: string;
  readonly session: string;
  readonly organization: string;
  readonly client: string;
  /** Of the signed authorize request the choice answers, which its code is found by again. */
  readonly requestDigest: string;
  readonly requestedScopes: readonly string[];
  readonly agent?: string | undefined;
  readonly newAgentName?: string | undefined;
  readonly asThemself: boolean;
  readonly targets: readonly PuniTarget[];
  readonly lifetimeSeconds: number;
}

const refusalOf = (error: string, description: string): PuniNamedErrorBody => ({
  error,
  error_description: description,
});

async function agentRefusal(
  { agents }: Pick<PuniConsentGuardPorts, 'agents'>,
  { agent, person, organization }: PuniConsentGuarded,
): Promise<PuniNamedErrorBody | undefined> {
  if (agent === undefined) return undefined;
  const found = await agents.byId(agent);
  if (found?.owner === person && found.organization === organization && !found.implicitFor) {
    return undefined;
  }
  return refusalOf('agent-not-yours', 'the agent is none of yours in the organization');
}

/** Under enforcement a delegation is made only from a session of the organization's own provider. */
async function enforcementRefusal(
  { rollouts, ssoConnections }: PuniConsentGuardPorts,
  { organization }: PuniConsentGuarded,
  ssoConnection: string | undefined,
): Promise<PuniNamedErrorBody | undefined> {
  if ((await rollouts.stateOf(organization)) !== 'enforced') return undefined;
  const connection = ssoConnection && (await ssoConnections.byId(ssoConnection));
  if (connection && connection.organization === organization) return undefined;
  return refusalOf(
    'sso-required',
    'the organization enforces SSO: delegate from a session of its identity provider',
  );
}

async function dcrRefusal(
  { clientOrigins, dcrSettings, namedClients }: PuniConsentGuardPorts,
  { client, organization }: PuniConsentGuarded,
): Promise<PuniNamedErrorBody | undefined> {
  const origin = await clientOrigins.originOf(client);
  if (origin === undefined) return refusalOf('invalid-client', `no client has the id ${client}`);
  if (origin === 'metadata-document' || namedClients.has(client)) return undefined;
  if ((await dcrSettings.dcrSettingOf(organization)) === 'allowed') return undefined;
  return refusalOf(
    'dcr-refused',
    'the organization refuses clients that registered themselves: ask its owner or an admin',
  );
}

interface PuniConsentGuarded {
  readonly person: string;
  readonly session: string;
  readonly organization: string;
  readonly client: string;
  readonly agent?: string | undefined;
}

/**
 * Why the person may not delegate to the client in the organization from the session: it has ended,
 * they are no member, the organization enforces SSO and the session is not of its provider, the
 * client registered itself where the organization refuses that, or the agent is not theirs. Its
 * caller holds organization:<id> and session:<id>, which a reset and a change of each take.
 */
export async function consentRefusalOf(
  ports: PuniConsentGuardPorts,
  guarded: PuniConsentGuarded,
): Promise<PuniNamedErrorBody | undefined> {
  const { person, session, organization } = guarded;
  const found = await ports.sessions.byId(session);
  if (found?.person !== person || found.expiresAt <= ports.clock.now()) return sessionEnded;
  if ((await ports.memberships.byKey({ organization, person })) === undefined) {
    return refusalOf('not-a-member', 'only a member of the organization delegates in it');
  }
  return (
    (await enforcementRefusal(ports, guarded, found.ssoConnection)) ??
    (await dcrRefusal(ports, guarded)) ??
    (await agentRefusal(ports, guarded))
  );
}

/**
 * Writes what the person chose for one signed authorize request, in place of an earlier choice for
 * the same request. It takes the organization's lock, then the session's, before it judges the
 * choice by `consentRefusalOf`, so that at most one choice of a session waits for each request.
 */
export function writeConsentChoice(
  ports: PuniConsentChoicePorts,
  asked: PuniConsentChoiceAsked,
): Promise<{ readonly choice: PuniConsentChoice } | { readonly refusal: PuniNamedErrorBody }> {
  const { clock, consentChoices, ids, locks } = ports;
  const { person, session, organization, requestDigest } = asked;
  return ports.transactionRunner.run(async () => {
    await locks.lock(`organization:${organization}`);
    await locks.lock(`session:${session}`);
    if (!asked.targets.every((target) => isTargetOfOrganization(target, organization))) {
      return { refusal: refusalOf('invalid-request', 'every target must be of the organization') };
    }
    const refusal = await consentRefusalOf(ports, asked);
    if (refusal !== undefined) return { refusal };
    const choice: PuniConsentChoice = {
      id: `consent_${ids.unique()}`,
      person,
      client: asked.client,
      session,
      requestDigest,
      organization,
      agent: asked.agent,
      newAgentName: asked.newAgentName,
      asThemself: asked.asThemself,
      scopes: asked.requestedScopes.filter((scope) => Object.hasOwn(accessCatalogue.scopes, scope)),
      targets: asked.targets,
      lifetimeSeconds: asked.lifetimeSeconds,
      state: 'pending',
      expiresAt: new Date(clock.now().getTime() + choiceSeconds * 1000),
    };
    await consentChoices.removePending({ session, requestDigest });
    await consentChoices.add(choice);
    return { choice };
  });
}

/** The reference oauth-provider gives the code of a signed request: its waiting choice's id. */
export async function consentReferenceOf(
  ports: {
    readonly clock: PuniClock;
    readonly consentChoices: Pick<PuniConsentChoiceRepository, 'pendingOf'>;
  },
  request: { readonly session: string; readonly requestDigest: string },
): Promise<string | undefined> {
  const choice = await ports.consentChoices.pendingOf(request);
  return choice !== undefined && choice.expiresAt > ports.clock.now() ? choice.id : undefined;
}

export interface PuniChosenCodePorts {
  readonly consentChoices: Pick<PuniConsentChoiceRepository, 'byId' | 'markUsed'>;
  /** `implicitOf` is there wherever a choice may be 'as themself', which the token endpoint's is. */
  readonly agents: Pick<PuniAgentRepository, 'add'> &
    Partial<Pick<PuniAgentRepository, 'implicitOf'>>;
  readonly grants: Pick<PuniGrantRepository, 'add'>;
  readonly ids: PuniIds;
}

/** The one resource the code is redeemed for, as `redeemCode` then checks it again. */
function resourceOf(request: PuniTokenRequest, code: PuniAuthorizationCode): string {
  const [only, ...more] = request.resource === undefined ? code.resources : [request.resource];
  if (only === undefined || more.length > 0) {
    return refuse('invalid_target', 'a code is redeemed for one resource: name it with resource');
  }
  return only;
}

/**
 * The agent the choice names, or the one it makes: a new named agent, or the implicit agent of the
 * person, client and organization, made at its first use and found again at each later one.
 */
async function agentOfChoice(
  { agents, ids }: PuniChosenCodePorts,
  { agent, asThemself, newAgentName, person, client, organization }: PuniConsentChoice,
): Promise<string> {
  if (agent !== undefined) return agent;
  const made = {
    id: `agent_${ids.unique()}`,
    kind: 'ai_agent',
    organization,
    owner: person,
  } as const;
  if (asThemself) {
    if (agents.implicitOf === undefined)
      throw new PuniImplicitAgentsUnread({ details: { client } });
    const implicit = await agents.implicitOf({ person, client, organization });
    if (implicit !== undefined) return implicit.id;
    await agents.add({
      ...made,
      name: `As themself, by ${client}`,
      implicitFor: { person, client },
    });
    return made.id;
  }
  const name = newAgentName ?? refuse('invalid_grant', 'the consent choice names no agent');
  await agents.add({ ...made, name });
  return made.id;
}

async function delegateByChoice(
  context: PuniGrantContext & PuniChosenCodePorts,
  choice: PuniConsentChoice,
  { code, request }: { readonly code: PuniAuthorizationCode; readonly request: PuniTokenRequest },
): Promise<void> {
  const now = context.clock.now();
  const { person, organization } = choice;
  if (choice.session !== code.session || choice.client !== code.client || person !== code.person) {
    refuse('invalid_grant', "the code's consent choice is of another session, client or person");
  }
  if (choice.expiresAt <= now) refuse('invalid_grant', "the code's consent choice has expired");
  const audience = resourceOf(request, code);
  if ((await context.consentChoices.markUsed(choice.id)) === 'taken') {
    refuse('invalid_grant', "the code's consent choice is used");
  }
  const agent = await agentOfChoice(context, choice);
  const expiresAt = new Date(now.getTime() + choice.lifetimeSeconds * 1000);
  await context.grants.add({
    id: `grant_${context.ids.unique()}`,
    kind: 'delegation',
    organization,
    person,
    session: choice.session,
    agent,
    client: choice.client,
    scopes: choice.scopes,
    targets: choice.targets,
    audience,
    depth: 0,
    authorizedBy: 'consent',
    asThemself: choice.asThemself,
    consentReference: choice.id,
    version: 1,
    expiresAt,
    idleUntil: expiresAt,
    state: 'active',
  });
}

/**
 * Redeems a code whose consent reference names a choice: in the code's transaction, the choice is
 * used by one conditional write and becomes the agent, where it is new, and the delegation, which
 * `redeemCode` then finds by the reference. A refusal there rolls them back with the use.
 */
export async function redeemChosenCode(
  context: PuniGrantContext & PuniChosenCodePorts,
  request: PuniTokenRequest,
): Promise<PuniTokenResponseBody> {
  const code =
    request.code === undefined ? undefined : await context.authorizationCodes.byCode(request.code);
  const reference = code?.consentReference;
  if (code !== undefined && reference !== undefined) {
    const isGranted = (await context.consentedGrants.byConsentReference(reference)) !== undefined;
    const choice = isGranted ? undefined : await context.consentChoices.byId(reference);
    if (choice !== undefined) await delegateByChoice(context, choice, { code, request });
  }
  return redeemCode(context, request);
}
