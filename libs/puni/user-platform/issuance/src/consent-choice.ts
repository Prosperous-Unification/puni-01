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
  PuniClock,
  PuniConsentChoice,
  PuniConsentChoiceRepository,
  PuniGrantRepository,
  PuniIds,
  PuniLockPort,
  PuniMembershipRepository,
  PuniSessionRepository,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import { redeemCode } from './authorization-code';
import type { PuniGrantContext } from './grant-context';
import { refuse } from './refusal';

/** As long as oauth-provider's signed request lasts, and then the code it gives. */
const choiceSeconds = 1200;

export interface PuniConsentChoicePorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly clock: PuniClock;
  readonly ids: PuniIds;
  readonly sessions: Pick<PuniSessionRepository, 'byId'>;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey'>;
  readonly agents: Pick<PuniAgentRepository, 'byId'>;
  readonly consentChoices: Pick<PuniConsentChoiceRepository, 'add' | 'removePending'>;
}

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
  readonly targets: readonly PuniTarget[];
  readonly lifetimeSeconds: number;
}

const refusalOf = (error: string, description: string): { refusal: PuniNamedErrorBody } => ({
  refusal: { error, error_description: description },
});

async function agentRefusal(
  { agents }: Pick<PuniConsentChoicePorts, 'agents'>,
  { agent, person, organization }: PuniConsentChoiceAsked,
): Promise<{ refusal: PuniNamedErrorBody } | undefined> {
  if (agent === undefined) return undefined;
  const found = await agents.byId(agent);
  if (found?.owner === person && found.organization === organization && !found.implicitFor) {
    return undefined;
  }
  return refusalOf('agent-not-yours', 'the agent is none of yours in the organization');
}

/**
 * Writes what the person chose for one signed authorize request, in place of an earlier choice for
 * the same request. It takes the organization's lock, then the session's, before it reads whether
 * the session lives, the membership and the agent, so that at most one choice of a session waits
 * for each request.
 */
export function writeConsentChoice(
  ports: PuniConsentChoicePorts,
  asked: PuniConsentChoiceAsked,
): Promise<{ readonly choice: PuniConsentChoice } | { readonly refusal: PuniNamedErrorBody }> {
  const { clock, consentChoices, ids, locks, memberships, sessions } = ports;
  const { person, session, organization, requestDigest } = asked;
  return ports.transactionRunner.run(async () => {
    await locks.lock(`organization:${organization}`);
    await locks.lock(`session:${session}`);
    const now = clock.now();
    const found = await sessions.byId(session);
    if (found?.person !== person || found.expiresAt <= now) return { refusal: sessionEnded };
    if ((await memberships.byKey({ organization, person })) === undefined) {
      return refusalOf('not-a-member', 'only a member of the organization delegates in it');
    }
    if (!asked.targets.every((target) => isTargetOfOrganization(target, organization))) {
      return refusalOf('invalid-request', 'every target must be of the organization');
    }
    const refusal = await agentRefusal(ports, asked);
    if (refusal !== undefined) return refusal;
    const choice: PuniConsentChoice = {
      id: `consent_${ids.unique()}`,
      person,
      client: asked.client,
      session,
      requestDigest,
      organization,
      agent: asked.agent,
      newAgentName: asked.newAgentName,
      asThemself: false,
      scopes: asked.requestedScopes.filter((scope) => Object.hasOwn(accessCatalogue.scopes, scope)),
      targets: asked.targets,
      lifetimeSeconds: asked.lifetimeSeconds,
      state: 'pending',
      expiresAt: new Date(now.getTime() + choiceSeconds * 1000),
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
  readonly agents: Pick<PuniAgentRepository, 'add'>;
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
  let { agent } = choice;
  if (agent === undefined) {
    const name =
      choice.newAgentName ?? refuse('invalid_grant', 'the consent choice names no agent');
    agent = `agent_${context.ids.unique()}`;
    await context.agents.add({ id: agent, kind: 'ai_agent', name, organization, owner: person });
  }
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
