import {
  type PuniDeviceDecisionBody,
  type PuniDeviceRequestBody,
  type PuniNamedErrorBody,
  type PuniReauthenticationRequiredBody,
  type PuniReauthenticationWay,
  sessionEnded,
} from '@puni-monorepo/user-platform-contracts';
import { isJustReauthenticated, organizationOfTargets } from '@puni-monorepo/user-platform-domain';
import type {
  PuniAgentRepository,
  PuniClock,
  PuniDeviceDecision,
  PuniDeviceExtension,
  PuniDeviceExtensionRepository,
  PuniDeviceRequestCode,
  PuniDeviceRequestCodeRepository,
  PuniLockPort,
  PuniSessionRepository,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import { consentRefusalOf, type PuniConsentGuardPorts } from './consent-choice';

export interface PuniDeviceRequestReadingPorts {
  readonly clock: PuniClock;
  readonly agents: Pick<PuniAgentRepository, 'byId'>;
  readonly deviceRequestCodes: Pick<PuniDeviceRequestCodeRepository, 'byUserCode'>;
  readonly deviceExtensions: Pick<PuniDeviceExtensionRepository, 'ofStoredCode'>;
}

export interface PuniDeviceDenialPorts extends PuniDeviceRequestReadingPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly sessions: Pick<PuniSessionRepository, 'byId'>;
  readonly deviceRequestCodes: PuniDeviceRequestCodeRepository;
}

export interface PuniDeviceApprovalPorts extends PuniDeviceDenialPorts, PuniConsentGuardPorts {
  readonly deviceExtensions: Pick<PuniDeviceExtensionRepository, 'ofStoredCode' | 'recordApproval'>;
  /** A password among them only where it still lets the person in. */
  readonly reauthenticationWaysOf: (person: string) => Promise<readonly PuniReauthenticationWay[]>;
}

interface PuniDeviceRequestAsked {
  readonly person: string;
  readonly userCode: string;
}

interface PuniDeviceDecisionAsked extends PuniDeviceRequestAsked {
  readonly session: string;
}

type PuniDecided =
  { readonly decision: PuniDeviceDecisionBody } | { readonly refusal: PuniNamedErrorBody };

const notFound: PuniNamedErrorBody = {
  error: 'device-request-not-found',
  error_description:
    'no device request waits for this code: check the code your device shows, or ask for a new one there',
};

const decidedAlready: PuniNamedErrorBody = {
  error: 'device-request-decided',
  error_description: 'this device request is approved or denied already',
};

const unscoped: PuniNamedErrorBody = {
  error: 'device-request-unscoped',
  error_description:
    "the device request's targets name no organization, or more than one: ask for a new code with targets of one organization",
};

interface PuniFoundRequest {
  readonly code: PuniDeviceRequestCode & { readonly client: string };
  readonly extension: PuniDeviceExtension;
}

/** The request of `userCode` while it lasts, unless another person has claimed or decided it. */
async function requestOf(
  ports: PuniDeviceRequestReadingPorts,
  { person, userCode }: PuniDeviceRequestAsked,
): Promise<PuniFoundRequest | undefined> {
  const code = await ports.deviceRequestCodes.byUserCode(userCode);
  if (code === undefined || code.expiresAt <= ports.clock.now()) return undefined;
  const { client } = code;
  if (client === undefined || (code.person !== undefined && code.person !== person)) {
    return undefined;
  }
  const extension = await ports.deviceExtensions.ofStoredCode(code.storedCode);
  return extension && { code: { ...code, client }, extension };
}

/** What the page shows of the request before the person decides on it. */
export async function deviceRequestOf(
  ports: PuniDeviceRequestReadingPorts,
  asked: PuniDeviceRequestAsked,
): Promise<{ readonly request: PuniDeviceRequestBody } | { readonly refusal: PuniNamedErrorBody }> {
  const found = await requestOf(ports, asked);
  if (found === undefined) return { refusal: notFound };
  const { code, extension } = found;
  const agent =
    extension.agent === undefined ? undefined : await ports.agents.byId(extension.agent);
  return {
    request: {
      userCode: asked.userCode,
      status: code.status,
      client: code.client,
      organization: organizationOfTargets(extension.targets),
      scopes: [...code.scopes],
      targets: [...extension.targets],
      agent: extension.agent,
      agentName: agent?.owner === asked.person ? agent.name : undefined,
      newAgentName: extension.newAgentName,
      lifetimeSeconds: extension.lifetimeSeconds,
      claimedHostName: extension.hostName,
    },
  };
}

async function decide(
  ports: Pick<PuniDeviceDenialPorts, 'deviceRequestCodes'>,
  { code }: PuniFoundRequest,
  { person, status }: { readonly person: string; readonly status: PuniDeviceDecision },
): Promise<PuniDecided> {
  if (code.status !== 'pending') return { refusal: decidedAlready };
  const decided = await ports.deviceRequestCodes.decide({ id: code.id, person, status });
  return decided === 'decided' ? { decision: { status } } : { refusal: decidedAlready };
}

async function reauthenticationRefusal(
  ports: Pick<PuniDeviceApprovalPorts, 'clock' | 'sessions' | 'reauthenticationWaysOf'>,
  { person, session }: { readonly person: string; readonly session: string },
): Promise<PuniReauthenticationRequiredBody | undefined> {
  const found = await ports.sessions.byId(session);
  if (isJustReauthenticated(found?.reauthenticatedAt, ports.clock.now())) return undefined;
  const ways = await ports.reauthenticationWaysOf(person);
  const how = ways.includes('password') ? 'enter your password, or sign in again' : 'sign in again';
  return {
    error: 'reauthentication-required',
    error_description: `approving a device needs a proof that it is still you from the last 10 minutes: ${how}`,
    ways,
  };
}

/**
 * Approves the device request whose user code the person typed, so that the device's next poll
 * redeems it for a delegation to its agent in the one organization its targets name. In one
 * transaction it takes organization:<id>, then session:<id>, and judges the approval as a consent
 * is judged (the session lives, the membership, the organization's enforcement and DCR setting, and
 * that a named agent is the person's own in it), and asks that the session re-authenticated in the
 * last 10 minutes. One conditional write that matches only a pending code decides it, so of an
 * approval and a denial at once one wins and the other is refused; the approving session is stored
 * with the request, and the redemption judges it again under the same locks.
 */
export function approveDeviceRequest(
  ports: PuniDeviceApprovalPorts,
  asked: PuniDeviceDecisionAsked,
): Promise<PuniDecided> {
  const { person, session } = asked;
  return ports.transactionRunner.run(async () => {
    const found = await requestOf(ports, asked);
    if (found === undefined) return { refusal: notFound };
    const organization = organizationOfTargets(found.extension.targets);
    if (organization === undefined) return { refusal: unscoped };
    await ports.locks.lock(`organization:${organization}`);
    await ports.locks.lock(`session:${session}`);
    const { client } = found.code;
    const { agent } = found.extension;
    const refusal =
      (await consentRefusalOf(ports, { person, session, organization, client, agent })) ??
      (await reauthenticationRefusal(ports, asked));
    if (refusal !== undefined) return { refusal };
    const decided = await decide(ports, found, { person, status: 'approved' });
    if ('decision' in decided) {
      const approval = { organization, approvingSession: session };
      await ports.deviceExtensions.recordApproval(found.code.storedCode, approval);
    }
    return decided;
  });
}

/**
 * Denies the device request, which leaves no agent and no delegation: the device's next poll is
 * answered access_denied. It takes the locks an approval takes and decides by the same conditional
 * write, so it never overwrites an approval that won.
 */
export function denyDeviceRequest(
  ports: PuniDeviceDenialPorts,
  asked: PuniDeviceDecisionAsked,
): Promise<PuniDecided> {
  const { person, session } = asked;
  return ports.transactionRunner.run(async () => {
    const found = await requestOf(ports, asked);
    if (found === undefined) return { refusal: notFound };
    const organization = organizationOfTargets(found.extension.targets);
    if (organization !== undefined) await ports.locks.lock(`organization:${organization}`);
    await ports.locks.lock(`session:${session}`);
    const live = await ports.sessions.byId(session);
    if (live?.person !== person || live.expiresAt <= ports.clock.now()) {
      return { refusal: sessionEnded };
    }
    return decide(ports, found, { person, status: 'denied' });
  });
}

/**
 * Why a delegation may not be made of an approval any longer, judged in the redemption's
 * transaction under organization:<id> and session:<id> of the approving session, which a password
 * reset, a membership change and enforcement take as well.
 */
export async function recheckDeviceApproval(
  ports: PuniConsentGuardPorts & { readonly locks: PuniLockPort },
  approval: {
    readonly person: string;
    readonly session: string;
    readonly organization: string;
    readonly client: string;
    readonly agent: string | undefined;
  },
): Promise<PuniNamedErrorBody | undefined> {
  await ports.locks.lock(`organization:${approval.organization}`);
  await ports.locks.lock(`session:${approval.session}`);
  return consentRefusalOf(ports, approval);
}
