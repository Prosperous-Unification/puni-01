import type {
  PuniTokenRequest,
  PuniTokenResponseBody,
} from '@puni-monorepo/user-platform-contracts';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';
import type {
  PuniAgentRepository,
  PuniDeviceCode,
  PuniDeviceCodeRedeemer,
  PuniDeviceExtension,
  PuniDeviceExtensionRepository,
  PuniDpopProofRepository,
  PuniDpopProofUse,
  PuniGrantRepository,
  PuniIds,
  PuniLockPort,
} from '@puni-monorepo/user-platform-ports';
import type { PuniConsentGuardPorts } from './consent-choice';
import { recheckDeviceApproval } from './device-approval';
import { spendDpopProof, verifyDpopProof } from './dpop';
import type { PuniGrantContext } from './grant-context';
import { mint } from './mint';
import { refuse } from './refusal';

/** RFC 8628 3.4. */
export const deviceCodeGrantType = 'urn:ietf:params:oauth:grant-type:device_code';

export interface PuniDeviceIssuancePorts extends PuniConsentGuardPorts {
  readonly locks: PuniLockPort;
  readonly grants: Pick<PuniGrantRepository, 'add'>;
  readonly agents: Pick<PuniAgentRepository, 'add' | 'byId'>;
  readonly deviceExtensions: Pick<PuniDeviceExtensionRepository, 'ofStoredCode'>;
  readonly dpopProofs: PuniDpopProofRepository;
  readonly ids: PuniIds;
  readonly tokenAddress: string;
}

export interface PuniDeviceRequestPorts {
  readonly deviceCodes: PuniDeviceCodeRedeemer;
  readonly dpopProof: string | undefined;
}

export type PuniDeviceGrantContext = PuniGrantContext &
  PuniDeviceIssuancePorts &
  PuniDeviceRequestPorts;

interface PreparedRedemption {
  readonly extension: PuniDeviceExtension;
  readonly resource: string;
  readonly proof: PuniDpopProofUse;
}

/** The device plugin's ownership check, with its texts. */
function authorizeFor(client: string) {
  return (code: PuniDeviceCode): void => {
    if (code.client === undefined) refuse('invalid_grant', 'invalid device code');
    if (code.client !== client) refuse('invalid_grant', 'Client ID mismatch');
  };
}

/** The one resource the token is for: one asked for among those approved, or the one approved. */
function resourceOf({ resource }: PuniTokenRequest, { resources }: PuniDeviceCode): string {
  if (resource !== undefined && !resources.includes(resource)) {
    refuse('invalid_target', 'Requested resource was not authorized by the user');
  }
  const [only, ...more] = resource === undefined ? resources : [resource];
  if (only === undefined || more.length > 0) {
    refuse('invalid_target', 'a device code is redeemed for one resource: name it with resource');
  }
  return only;
}

function prepareFor(context: PuniDeviceGrantContext, request: PuniTokenRequest) {
  return async (code: PuniDeviceCode): Promise<PreparedRedemption> => {
    // By the hash on the row the plugin found by hashing the code given, never by the code itself.
    const extension = await context.deviceExtensions.ofStoredCode(code.storedCode);
    if (extension?.dpopJkt === undefined) {
      return refuse('invalid_grant', 'the device code names no DPoP key of a device request');
    }
    const resource = resourceOf(request, code);
    const { value: proof, problem } = await verifyDpopProof({
      proof: context.dpopProof,
      method: 'POST',
      address: context.tokenAddress,
      expectedThumbprint: extension.dpopJkt,
      now: context.clock.now(),
    });
    if (proof === undefined) return refuse('invalid_dpop_proof', problem);
    return { extension, resource, proof };
  };
}

interface PuniApproval {
  readonly organization: string;
  readonly person: string;
  readonly session: string;
}

function approvalOf({ person }: PuniDeviceCode, { extension }: PreparedRedemption): PuniApproval {
  const { organization, approvingSession: session } = extension;
  if (organization === undefined || person === undefined || session === undefined) {
    return refuse('invalid_grant', 'the device request was approved for no organization');
  }
  return { organization, person, session };
}

async function delegationOf(
  context: PuniDeviceGrantContext,
  code: PuniDeviceCode,
  { organization, person, session }: PuniApproval,
  { extension, resource }: PreparedRedemption,
): Promise<PuniGrant> {
  const { newAgentName } = extension;
  let { agent } = extension;
  if (agent === undefined) {
    if (newAgentName === undefined)
      return refuse('invalid_grant', 'the device request names no agent');
    agent = `agent_${context.ids.unique()}`;
    await context.agents.add({
      id: agent,
      kind: 'ai_agent',
      name: newAgentName,
      organization,
      owner: person,
    });
  }
  const now = context.clock.now();
  const expiresAt = new Date(now.getTime() + extension.lifetimeSeconds * 1000);
  return {
    id: `grant_${context.ids.unique()}`,
    kind: 'delegation',
    organization,
    person,
    session,
    agent,
    client: code.client,
    scopes: code.scopes,
    targets: extension.targets,
    audience: resource,
    depth: 0,
    authorizedBy: 'device',
    asThemself: false,
    version: 1,
    expiresAt,
    idleUntil: expiresAt,
    state: 'active',
  };
}

/**
 * The device plugin spends the code outside a transaction of auth, through the outer adapter. The
 * proof is checked before, so a wrong one leaves the code for a retry, and recorded after, as
 * oauth-provider orders the two. The transaction that makes the delegation first judges the approval
 * again by `recheckDeviceApproval`, under its locks, so a refusal there leaves a spent code and
 * nothing else. No refresh token: the refresh grant asks no proof of a bound key.
 */
export async function redeemDeviceGrant(
  context: PuniDeviceGrantContext,
  request: PuniTokenRequest,
): Promise<PuniTokenResponseBody> {
  const { device_code: deviceCode } = request;
  if (deviceCode === undefined) return refuse('invalid_request', 'device_code is required');
  const answer = await context.deviceCodes.redeem(deviceCode, {
    client: context.client,
    authorize: authorizeFor(context.client),
    prepare: prepareFor(context, request),
  });
  if ('refusal' in answer) {
    return refuse(answer.refusal.error, answer.refusal.error_description);
  }
  const { redeemed, prepared } = answer;
  const approval = approvalOf(redeemed, prepared);
  const { client } = context;
  const { agent } = prepared.extension;
  return context.transactionRunner.run(async () => {
    const refusal = await recheckDeviceApproval(context, { ...approval, client, agent });
    if (refusal !== undefined) {
      return refuse('invalid_grant', `the approval no longer holds: ${refusal.error_description}`);
    }
    const spent = await spendDpopProof(context.dpopProofs, prepared.proof);
    if (spent.value === undefined) return refuse('invalid_dpop_proof', spent.problem);
    const grant = await delegationOf(context, redeemed, approval, prepared);
    await context.grants.add(grant);
    const minted = await mint(context, grant, {
      resource: prepared.resource,
      keyThumbprint: prepared.proof.keyThumbprint,
    });
    if (minted.value === undefined) return refuse('invalid_grant', minted.problem);
    return {
      access_token: minted.value.token,
      token_type: 'DPoP',
      expires_in: minted.value.expiresIn,
      scope: grant.scopes.join(' '),
    };
  });
}
