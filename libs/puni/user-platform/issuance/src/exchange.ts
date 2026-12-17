import { calculateJwkThumbprint, decodeJwt, decodeProtectedHeader, errors } from 'jose';
import {
  accessTokenType,
  type PuniTokenRequest,
  type PuniTokenResponseBody,
  readTokenExchange,
} from '@puni-monorepo/user-platform-contracts';
import {
  isIdleLapsed,
  isTargetWithin,
  type PuniGrant,
  type PuniTarget,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniAccessTokenClaims,
  PuniActor,
  PuniAgentRepository,
  PuniDpopProofRepository,
  PuniDpopProofUse,
  PuniGrantRepository,
  PuniIds,
  PuniLockPort,
  PuniSubjectTokenVerifier,
} from '@puni-monorepo/user-platform-ports';
import { spendDpopProof, verifyDpopProof } from './dpop';
import type { PuniGrantContext } from './grant-context';
import { mint } from './mint';
import { lockTreeOf } from './refresh-families';
import { refuse } from './refusal';

/** RFC 8693 2.1. */
export const tokenExchangeGrantType = 'urn:ietf:params:oauth:grant-type:token-exchange';

const maxDepth = 3;
const mostLiveChildren = 10;

export interface PuniExchangeIssuancePorts {
  readonly locks: PuniLockPort;
  /** `replace` only as `lockTreeOf` asks the ports of revoking a tree, which it shares. */
  readonly grants: Pick<
    PuniGrantRepository,
    'add' | 'byId' | 'ancestorsOf' | 'activeChildrenOf' | 'replace'
  >;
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

async function refuseAtChildCap(context: PuniExchangeContext, parent: PuniGrant): Promise<void> {
  const now = context.clock.now();
  const children = await context.grants.activeChildrenOf([parent.id]);
  const live = children.filter((child) => child.expiresAt > now && !isIdleLapsed(child, now));
  if (live.length >= mostLiveChildren) {
    refuse(
      'invalid_grant',
      `the parent delegation has ${String(mostLiveChildren)} live children, the most it may: revoke one first`,
    );
  }
}

/** Where the request names a lifetime, one past its parent's end is refused; else the end is cut. */
function childEndOf(
  context: PuniExchangeContext,
  parent: PuniGrant,
  { request, lifetimeSeconds }: { request: PuniTokenRequest; lifetimeSeconds: number },
) {
  const ends = context.clock.now().getTime() + lifetimeSeconds * 1000;
  if (request.lifetime_seconds !== undefined && ends > parent.expiresAt.getTime()) {
    refuse('invalid_request', "the requested lifetime_seconds outlasts the parent delegation's");
  }
  return new Date(Math.min(ends, parent.expiresAt.getTime()));
}

async function actOf(context: PuniExchangeContext, parent: PuniGrant): Promise<PuniActor> {
  const chain = [parent, ...(await context.grants.ancestorsOf(parent.id))];
  return chain.toReversed().reduce<PuniActor>(
    (inner, { id, agent }) => ({
      sub: agent ?? refuse('invalid_grant', `the delegation ${id} of the chain names no agent`),
      act: inner,
    }),
    { sub: parent.person },
  );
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
 * ends no later; the chain is at most three deep and a parent has at most ten live children. The
 * child's `act` holds its parent's agent outermost and the person innermost. The subject token is
 * proved against auth's keys before the transaction, since they are read through the outer adapter.
 * In it, organization:<id> and grant-tree:<id of the root grant> are taken before the proofs are
 * recorded, the live children counted and the parent read, so a revocation of the tree or a second
 * exchange waits for the child or sees it.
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
    const found = await context.grants.byId(claims.puni_grant);
    if (found === undefined)
      return refuse('invalid_grant', 'the subject token stands for no grant');
    await lockTreeOf(context, found);
    for (const use of [parentUse, childUse]) {
      const spent = await spendDpopProof(context.dpopProofs, use);
      if (spent.value === undefined) refuse('invalid_dpop_proof', spent.problem);
    }
    const parent = await liveParentOf(context, claims);
    await refuseAtChildCap(context, parent);
    const { scopes, targets } = narrowedOf(parent, request, asked);
    const ends = childEndOf(context, parent, { request, lifetimeSeconds: asked.lifetimeSeconds });
    const act = await actOf(context, parent);
    const agent = await childAgentOf(context, parent, asked);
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
      expiresAt: ends,
      idleUntil: ends,
      state: 'active',
    };
    await context.grants.add(child);
    // mint names the person alone as the actor; the chain above the child is the exchange's to add.
    const tokenSigner = {
      sign: (signing: PuniAccessTokenClaims) => context.tokenSigner.sign({ ...signing, act }),
    };
    const minted = await mint({ ...context, tokenSigner }, child, {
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
