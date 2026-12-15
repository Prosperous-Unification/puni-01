import { calculateJwkThumbprint, decodeJwt, decodeProtectedHeader, errors } from 'jose';
import {
  accessTokenType,
  type PuniTokenRequest,
  type PuniTokenResponseBody,
  readTokenExchange,
} from '@puni-monorepo/user-platform-contracts';
import {
  isTargetWithin,
  type PuniGrant,
  type PuniTarget,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniAccessTokenClaims,
  PuniAgentRepository,
  PuniDpopProofRepository,
  PuniDpopProofUse,
  PuniGrantRepository,
  PuniIds,
  PuniSubjectTokenVerifier,
} from '@puni-monorepo/user-platform-ports';
import { spendDpopProof, verifyDpopProof } from './dpop';
import type { PuniGrantContext } from './grant-context';
import { mint } from './mint';
import { refuse } from './refusal';

/** RFC 8693 2.1. */
export const tokenExchangeGrantType = 'urn:ietf:params:oauth:grant-type:token-exchange';

const maxDepth = 3;

export interface PuniExchangeIssuancePorts {
  readonly grants: Pick<PuniGrantRepository, 'add' | 'byId'>;
  readonly agents: Pick<PuniAgentRepository, 'add' | 'byId'>;
  readonly dpopProofs: PuniDpopProofRepository;
  readonly ids: PuniIds;
  readonly tokenAddress: string;
}

export interface PuniExchangeRequestPorts {
  readonly subjectTokens: PuniSubjectTokenVerifier;
  /** The DPoP header's value, a proof by the child's key. */
  readonly dpopProof: string | undefined;
}

type PuniExchangeContext = PuniGrantContext & PuniExchangeIssuancePorts & PuniExchangeRequestPorts;

async function hashOf(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return new Uint8Array(digest).toBase64({ alphabet: 'base64url', omitPadding: true });
}

/** The thumbprint of the key in the proof's header, which the proof's own check then holds it to. */
async function keyOfProof(proof: string | undefined): Promise<string | undefined> {
  try {
    // jose types the header's jwk, but passes on whatever JSON the proof holds there.
    const { jwk }: { readonly jwk?: unknown } = decodeProtectedHeader(proof ?? '');
    if (typeof jwk !== 'object' || jwk === null || Array.isArray(jwk)) return undefined;
    return await calculateJwkThumbprint(jwk, 'sha256');
  } catch (cause) {
    // A header or key jose cannot read, which the proof's own check names.
    if (cause instanceof errors.JOSEError) return undefined;
    throw cause;
  }
}

async function proveParent(
  context: PuniExchangeContext,
  { subjectToken, proof, key }: { subjectToken: string; proof: string; key: string },
): Promise<PuniDpopProofUse> {
  const { value: use, problem } = await verifyDpopProof({
    proof,
    method: 'POST',
    address: context.tokenAddress,
    expectedThumbprint: key,
    now: context.clock.now(),
  });
  if (use === undefined) return refuse('invalid_dpop_proof', `subject_token_proof: ${problem}`);
  // RFC 9449 4.2: `ath` ties the proof to this one token of the key.
  if (decodeJwt(proof)['ath'] !== (await hashOf(subjectToken))) {
    return refuse('invalid_dpop_proof', 'subject_token_proof ath does not match the subject token');
  }
  return use;
}

async function proveChild(context: PuniExchangeContext): Promise<PuniDpopProofUse> {
  const { value: use, problem } = await verifyDpopProof({
    proof: context.dpopProof,
    method: 'POST',
    address: context.tokenAddress,
    expectedThumbprint: (await keyOfProof(context.dpopProof)) ?? '',
    now: context.clock.now(),
  });
  return use ?? refuse('invalid_dpop_proof', problem);
}

/** The parent the subject token stands for, while it is live, of its client and may have children. */
async function liveParentOf(
  context: PuniExchangeContext,
  claims: PuniAccessTokenClaims,
): Promise<PuniGrant> {
  const parent = await context.grants.byId(claims.puni_grant);
  const isLive =
    parent?.state === 'active' &&
    parent.expiresAt > context.clock.now() &&
    parent.version === claims.puni_fence;
  if (!isLive || parent.kind !== 'delegation' || parent.agent !== claims.sub) {
    return refuse('invalid_grant', 'the subject token stands for no live delegation');
  }
  if (parent.client !== context.client) {
    return refuse('invalid_grant', 'the subject token is of another client');
  }
  if (parent.asThemself) {
    return refuse('invalid_grant', "a delegation 'as themself' is never exchanged for a child");
  }
  if (parent.depth + 1 > maxDepth) {
    return refuse('invalid_grant', `a chain of delegations is at most ${String(maxDepth)} deep`);
  }
  return parent;
}

function narrowedOf(
  parent: PuniGrant,
  request: PuniTokenRequest,
  asked: { readonly targets: readonly PuniTarget[] },
) {
  const scopes = request.scope?.split(' ').filter((scope) => scope !== '') ?? parent.scopes;
  if (scopes.some((scope) => !parent.scopes.includes(scope))) {
    refuse('invalid_scope', 'the requested scope exceeds the parent delegation');
  }
  const targets = asked.targets.length === 0 ? parent.targets : asked.targets;
  if (!targets.every((target) => parent.targets.some((outer) => isTargetWithin(target, outer)))) {
    refuse('invalid_target', "a requested target lies outside the parent delegation's");
  }
  if (request.resource !== undefined && request.resource !== parent.audience) {
    refuse('invalid_target', 'requested resource not authorized');
  }
  return { scopes, targets };
}

async function childAgentOf(
  context: PuniExchangeContext,
  parent: PuniGrant,
  {
    agent,
    newAgentName,
  }: { readonly agent?: string | undefined; readonly newAgentName?: string | undefined },
): Promise<string> {
  const { person, organization } = parent;
  if (agent !== undefined) {
    const found = await context.agents.byId(agent);
    const isOwned = found?.owner === person && found.organization === organization;
    if (!isOwned || found.implicitFor) {
      return refuse('invalid_grant', "the agent is none of the delegation's person there");
    }
    return agent;
  }
  const id = `agent_${context.ids.unique()}`;
  const name = newAgentName ?? refuse('invalid_request', 'the exchange names no agent');
  await context.agents.add({ id, kind: 'ai_agent', name, organization, owner: person });
  return id;
}

/**
 * RFC 8693 token exchange: a parent agent's token, bound by DPoP, becomes the token of a child
 * delegation to a sub-agent it names, bound to the key of the request's DPoP header. Two proofs:
 * `subject_token_proof` by the parent's key, whose `ath` is the subject token's hash, and the DPoP
 * header by the child's. A bearer token is refused, and so is a token of another client.
 *
 * The child has its parent's person and organization, at most its scopes, targets and resource and
 * ends no later; the chain is at most three deep. The subject token is proved against auth's keys
 * before the transaction, since they are read through the outer adapter; the proofs are recorded,
 * the parent read and the child made in it.
 */
export async function exchangeToken(
  context: PuniExchangeContext,
  request: PuniTokenRequest,
): Promise<PuniTokenResponseBody> {
  const { value: asked, problem } = readTokenExchange(request);
  if (asked === undefined) return refuse('invalid_request', problem);
  const claims = await context.subjectTokens.claimsOf(asked.subjectToken);
  if (claims === undefined) {
    return refuse('invalid_grant', 'the subject token is no access token of auth');
  }
  const key = claims.cnf?.jkt;
  if (key === undefined) {
    return refuse('invalid_grant', 'the subject token is bound to no key, so it is not exchanged');
  }
  if (claims.client_id !== context.client) {
    return refuse('invalid_grant', 'the subject token is of another client');
  }
  const proof = asked.subjectTokenProof;
  const parentUse = await proveParent(context, { subjectToken: asked.subjectToken, proof, key });
  const childUse = await proveChild(context);
  return context.transactionRunner.run(async () => {
    for (const use of [parentUse, childUse]) {
      const spent = await spendDpopProof(context.dpopProofs, use);
      if (spent.value === undefined) refuse('invalid_dpop_proof', spent.problem);
    }
    const parent = await liveParentOf(context, claims);
    const { scopes, targets } = narrowedOf(parent, request, asked);
    const agent = await childAgentOf(context, parent, asked);
    const now = context.clock.now();
    const ends = Math.min(now.getTime() + asked.lifetimeSeconds * 1000, parent.expiresAt.getTime());
    const child: PuniGrant = {
      id: `grant_${context.ids.unique()}`,
      kind: 'delegation',
      organization: parent.organization,
      person: parent.person,
      session: parent.session,
      agent,
      client: context.client,
      scopes,
      targets,
      audience: parent.audience,
      parent: parent.id,
      depth: parent.depth + 1,
      authorizedBy: 'exchange',
      asThemself: false,
      version: 1,
      expiresAt: new Date(ends),
      idleUntil: new Date(ends),
      state: 'active',
    };
    await context.grants.add(child);
    const minted = await mint(context, child, {
      resource: child.audience,
      keyThumbprint: childUse.keyThumbprint,
    });
    if (minted.value === undefined) return refuse('invalid_grant', minted.problem);
    return {
      access_token: minted.value.token,
      token_type: 'DPoP',
      expires_in: minted.value.expiresIn,
      scope: child.scopes.join(' '),
      issued_token_type: accessTokenType,
    };
  });
}
