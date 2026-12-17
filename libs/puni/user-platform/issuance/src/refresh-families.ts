import type {
  PuniNamedErrorBody,
  PuniTokenRequest,
  PuniTokenResponseBody,
} from '@puni-monorepo/user-platform-contracts';
import { calculateJwkThumbprint, decodeProtectedHeader, errors } from 'jose';
import {
  cappedEndOf,
  idleEndOf,
  isIdleLapsed,
  platformSessionPolicy,
  type PuniGrant,
  type PuniGrantId,
  type PuniSessionPolicy,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniAuthorizationCode,
  PuniClock,
  PuniDpopProofRepository,
  PuniDpopProofUse,
  PuniGrantRepository,
  PuniGrantUseRepository,
  PuniLockPort,
  PuniRefreshFamily,
  PuniRefreshTokenRepository,
  PuniSessionPolicyRepository,
  PuniSubjectTokenVerifier,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import { type PuniChosenCodePorts, redeemChosenCode } from './consent-choice';
import { spendDpopProof, verifyDpopProof } from './dpop';
import { PuniGrantChangedUnderLock } from './failures';
import type { PuniGrantContext } from './grant-context';
import { mint } from './mint';
import { refresh } from './refresh-token';
import { refuse } from './refusal';

export interface PuniRefreshFamilyPorts {
  readonly locks: PuniLockPort;
  readonly sessionPolicies: PuniSessionPolicyRepository;
  readonly grants: Pick<
    PuniGrantRepository,
    'add' | 'byId' | 'ancestorsOf' | 'activeChildrenOf' | 'replace'
  > &
    PuniGrantUseRepository;
  readonly dpopProofs: PuniDpopProofRepository;
  readonly tokenAddress: string;
}

type PuniFamilyContext = PuniGrantContext &
  PuniChosenCodePorts &
  PuniRefreshFamilyPorts & {
    /** The DPoP header's value, which binds a family to its key and proves each of its refreshes. */
    readonly dpopProof: string | undefined;
  };

/** A refusal that keeps what was written before it: a revocation by a replay or a lapse. */
type PuniGuardedOutcome =
  { readonly token: PuniTokenResponseBody } | { readonly refusal: PuniNamedErrorBody };

const invalidCode = { error: 'invalid_grant', error_description: 'invalid code' };
const invalidRefresh = { error: 'invalid_grant', error_description: 'invalid refresh token' };

const lapsedRefusal = ({ id }: PuniGrant): PuniNamedErrorBody => ({
  error: 'invalid_grant',
  error_description: `the grant ${id} lapsed: it was not used within its organization's idle timeout`,
});

async function policyOf(
  { sessionPolicies }: Pick<PuniRefreshFamilyPorts, 'sessionPolicies'>,
  organization: string,
): Promise<PuniSessionPolicy> {
  return (await sessionPolicies.ofOrganization(organization)) ?? platformSessionPolicy;
}

/**
 * A grant the token endpoint makes ends by its organization's lifetime and lapses by its idle time.
 * A child hangs on its parent, so it is made under the parent's organization and tree, which a
 * revocation takes before it reads the descendants, and only while the parent still lives there.
 */
export async function addCappedGrant(
  ports: Pick<PuniRefreshFamilyPorts, 'locks' | 'sessionPolicies' | 'grants'> & {
    readonly clock: PuniClock;
  },
  grant: PuniGrant,
): Promise<void> {
  const policy = await policyOf(ports, grant.organization);
  const from = ports.clock.now();
  const parent =
    grant.parent === undefined ? undefined : await lockedLiveParentOf(ports, grant.parent, from);
  const expiresAt = cappedEndOf({
    from,
    asked: grant.expiresAt,
    policy,
    parentEnds: parent?.expiresAt,
  });
  const idleUntil = idleEndOf({ lastUse: from, policy, expiresAt });
  await ports.grants.add({ ...grant, expiresAt, idleUntil });
}

async function lockedLiveParentOf(
  ports: Pick<PuniRefreshFamilyPorts, 'locks' | 'grants'>,
  id: PuniGrantId,
  now: Date,
): Promise<PuniGrant> {
  const found = await ports.grants.byId(id);
  if (found !== undefined) await lockTreeOf(ports, found);
  const parent = await ports.grants.byId(id);
  if (parent?.state !== 'active' || parent.expiresAt <= now) {
    return refuse('invalid_grant', `the parent delegation ${id} is revoked or has ended`);
  }
  return parent;
}

/** What revoking a grant's tree under its organization's and tree's locks reads and writes. */
export interface PuniTreeRevocationPorts {
  readonly locks: PuniLockPort;
  readonly grants: Pick<PuniGrantRepository, 'ancestorsOf' | 'activeChildrenOf' | 'replace'>;
  readonly refreshTokens: Pick<PuniRefreshTokenRepository, 'revokeFamiliesOfGrants'>;
}

async function rootOf(
  context: { readonly grants: Pick<PuniGrantRepository, 'ancestorsOf'> },
  grant: PuniGrant,
): Promise<PuniGrantId> {
  if (grant.parent === undefined) return grant.id;
  return (await context.grants.ancestorsOf(grant.id)).at(-1)?.id ?? grant.id;
}

/** The order every flow here takes them in, the organization first, before it reads what they guard. */
async function lockInOrder(
  { locks }: Pick<PuniTreeRevocationPorts, 'locks'>,
  held: {
    readonly organization: string;
    readonly codeHash?: string | undefined;
    readonly root?: string | undefined;
  },
): Promise<void> {
  await locks.lock(`organization:${held.organization}`);
  if (held.codeHash !== undefined) await locks.lock(`code:${held.codeHash}`);
  if (held.root !== undefined) await locks.lock(`grant-tree:${held.root}`);
}

/** organization:<id> of `grant`, then grant-tree:<id of its root>, which never change. */
export async function lockTreeOf(
  ports: Pick<PuniTreeRevocationPorts, 'locks' | 'grants'>,
  grant: PuniGrant,
): Promise<void> {
  await lockInOrder(ports, { organization: grant.organization, root: await rootOf(ports, grant) });
}

/** Revokes `grant` where it is active, every active descendant, and the families of them all. */
export async function revokeGrantTree(
  context: PuniTreeRevocationPorts,
  grant: PuniGrant,
): Promise<readonly PuniGrantId[]> {
  const tree = new Map([[grant.id, grant]]);
  let level: readonly PuniGrant[] = [grant];
  while (level.length > 0) {
    const children = await context.grants.activeChildrenOf(level.map(({ id }) => id));
    level = children.filter(({ id }) => !tree.has(id));
    for (const child of level) tree.set(child.id, child);
  }
  const revoked: PuniGrantId[] = [];
  for (const member of tree.values()) {
    if (member.state !== 'active') continue;
    const replaced = { ...member, state: 'revoked' as const, version: member.version + 1 };
    if ((await context.grants.replace(replaced)) === 'stale') {
      throw new PuniGrantChangedUnderLock({ details: { grant: member.id } });
    }
    revoked.push(member.id);
  }
  await context.refreshTokens.revokeFamiliesOfGrants([...tree.keys()]);
  return revoked;
}

type PuniFamilyEndPorts = PuniTreeRevocationPorts & {
  readonly refreshTokens: Pick<
    PuniRefreshTokenRepository,
    'revokeFamily' | 'revokeFamiliesOfKey' | 'revokeFamiliesOfGrants'
  >;
};

/** A bearer family is its code's redemption alone; a bound one is every family of its grant and key. */
async function endFamily(
  context: PuniFamilyEndPorts,
  family: PuniRefreshFamily,
  grant: PuniGrant,
): Promise<void> {
  const { keyThumbprint } = family;
  if (keyThumbprint === undefined) {
    await context.refreshTokens.revokeFamily(family.id);
    return;
  }
  await context.refreshTokens.revokeFamiliesOfKey({ grant: grant.id, keyThumbprint });
  // A child row does not name the key its exchange was proved by, so every child goes.
  for (const child of await context.grants.activeChildrenOf([grant.id])) {
    await revokeGrantTree(context, child);
  }
}

async function recordUse(context: PuniFamilyContext, grant: PuniGrant, now: Date): Promise<void> {
  const policy = await policyOf(context, grant.organization);
  const { id, expiresAt } = grant;
  const idleUntil = idleEndOf({ lastUse: now, policy, expiresAt });
  if ((await context.grants.recordUse({ id, at: now, idleUntil, expiresAt })) === 'idle') {
    const { error, error_description: description } = lapsedRefusal(grant);
    refuse(error, description);
  }
}

/**
 * The grant as its organization's policy bounds it now: a lifetime or idle timeout shortened since
 * it was made or last used holds from its next use, counted from then.
 */
async function underPolicyOf(context: PuniFamilyContext, grant: PuniGrant, now: Date) {
  const policy = await policyOf(context, grant.organization);
  const unusedSince = new Date(now.getTime() - policy.idleTimeoutSeconds * 1000);
  const use = await context.grants.useOf(grant.id);
  if (use === undefined) return { current: grant, unusedSince };
  const expiresAt = cappedEndOf({ from: use.madeAt, asked: grant.expiresAt, policy });
  const idleEnd = idleEndOf({ lastUse: use.lastUsedAt, policy, expiresAt });
  const idleUntil = idleEnd < grant.idleUntil ? idleEnd : grant.idleUntil;
  return { current: { ...grant, expiresAt, idleUntil }, unusedSince };
}

/** The thumbprint of the key in a proof's header, which the proof's own check then holds it to. */
async function keyOfProof(proof: string): Promise<string | undefined> {
  try {
    // jose types the header's jwk, but passes on whatever JSON the proof holds there.
    const { jwk }: { readonly jwk?: unknown } = decodeProtectedHeader(proof);
    if (typeof jwk !== 'object' || jwk === null || Array.isArray(jwk)) return undefined;
    return await calculateJwkThumbprint(jwk, 'sha256');
  } catch (cause) {
    // A header or key jose cannot read, which the proof's own check names.
    if (cause instanceof errors.JOSEError) return undefined;
    throw cause;
  }
}

/** The request's DPoP proof, checked: by `boundKey` where the family has one, else by its own key. */
async function proofOf(context: PuniFamilyContext, boundKey?: string): Promise<PuniDpopProofUse> {
  const { dpopProof: proof } = context;
  const { value, problem } = await verifyDpopProof({
    proof,
    method: 'POST',
    address: context.tokenAddress,
    expectedThumbprint: boundKey ?? (proof === undefined ? '' : ((await keyOfProof(proof)) ?? '')),
    now: context.clock.now(),
  });
  return value ?? refuse('invalid_dpop_proof', problem);
}

async function spendProof(context: PuniFamilyContext, use: PuniDpopProofUse): Promise<void> {
  const spent = await spendDpopProof(context.dpopProofs, use);
  if (spent.value === undefined) refuse('invalid_dpop_proof', spent.problem);
}

/** `issued` with its access token made again, bound to `keyThumbprint` (RFC 9449 5). */
async function boundTokenOf(
  context: PuniFamilyContext,
  issued: PuniTokenResponseBody,
  { grant, keyThumbprint }: { readonly grant: PuniGrant; readonly keyThumbprint: string },
): Promise<PuniTokenResponseBody> {
  const minted = await mint(context, grant, { resource: grant.audience, keyThumbprint });
  if (minted.value === undefined) return refuse('invalid_grant', minted.problem);
  const { token, expiresIn } = minted.value;
  return { ...issued, access_token: token, token_type: 'DPoP', expires_in: expiresIn };
}

function answerOf(outcome: PuniGuardedOutcome): PuniTokenResponseBody {
  if ('token' in outcome) return outcome.token;
  return refuse(outcome.refusal.error, outcome.refusal.error_description);
}

/** The organization a code's grant is of, or its consent choice where the grant is still to be made. */
async function codeHolderOf(
  context: PuniFamilyContext,
  code: PuniAuthorizationCode | undefined,
  hash: string,
): Promise<{ readonly organization: string; readonly grant?: PuniGrant } | undefined> {
  if (code === undefined) {
    const [family] = await context.refreshTokens.familiesOfCode(hash);
    const grant = family && (await context.grants.byId(family.grant));
    return grant && { organization: grant.organization, grant };
  }
  const reference = code.consentReference;
  if (reference === undefined) return undefined;
  const grant = await context.consentedGrants.byConsentReference(reference);
  if (grant !== undefined) return { organization: grant.organization, grant };
  const choice = await context.consentChoices.byId(reference);
  return choice && { organization: choice.organization };
}

async function revokeGrantsOfCode(context: PuniFamilyContext, hash: string): Promise<void> {
  const families = await context.refreshTokens.familiesOfCode(hash);
  for (const id of new Set(families.map(({ grant }) => grant))) {
    const grant = await context.grants.byId(id);
    if (grant !== undefined) await revokeGrantTree(context, grant);
  }
}

/**
 * The context a code is redeemed in: the grant a pending choice becomes takes the id its tree was
 * locked by, and a proofed request's family is bound to the proof's key.
 */
function redeemingOf(
  context: PuniFamilyContext,
  {
    madeId,
    keyThumbprint,
  }: { readonly madeId: PuniGrantId | undefined; readonly keyThumbprint: string | undefined },
): PuniFamilyContext {
  const { grants, refreshTokens } = context;
  return {
    ...context,
    grants: {
      ...grants,
      add: (grant) => grants.add(madeId === undefined ? grant : { ...grant, id: madeId }),
    },
    refreshTokens: {
      ...refreshTokens,
      addFamily: (family) => refreshTokens.addFamily({ ...family, keyThumbprint }),
    },
  };
}

/**
 * Redeems a code once, and takes a second use of it for a replay that revokes every token of its
 * grant: the grant, its descendants and their families. The code's family keeps its hash, by which
 * a spent code is told from an unknown one. A grant's organization and root never change, so they
 * are read to find the locks; all that is decided by is read again under them. A pending choice's
 * grant is given its id first, so that its tree is locked as any other. A request with a DPoP proof
 * gets a family bound to the proof's key and an access token bound to it.
 */
export async function redeemAuthorizationCode(
  context: PuniFamilyContext,
  request: PuniTokenRequest,
): Promise<PuniTokenResponseBody> {
  const { code: text } = request;
  if (text === undefined) return refuse('invalid_request', 'code is required');
  const proof = context.dpopProof === undefined ? undefined : await proofOf(context);
  const outcome = await context.transactionRunner.run(async (): Promise<PuniGuardedOutcome> => {
    const codeHash = await context.authorizationCodes.hashOf(text);
    const holder = await codeHolderOf(
      context,
      await context.authorizationCodes.byCode(text),
      codeHash,
    );
    let madeId: PuniGrantId | undefined;
    if (holder !== undefined) {
      if (holder.grant === undefined) madeId = `grant_${context.ids.unique()}`;
      const root = holder.grant === undefined ? madeId : await rootOf(context, holder.grant);
      await lockInOrder(context, { organization: holder.organization, codeHash, root });
    }
    const code = await context.authorizationCodes.byCode(text);
    if (code === undefined) {
      await revokeGrantsOfCode(context, codeHash);
      return { refusal: invalidCode };
    }
    if (proof !== undefined) await spendProof(context, proof);
    const keyThumbprint = proof?.keyThumbprint;
    const issued = await redeemChosenCode(redeemingOf(context, { madeId, keyThumbprint }), request);
    const reference = code.consentReference;
    const grant =
      reference === undefined
        ? undefined
        : await context.consentedGrants.byConsentReference(reference);
    if (grant === undefined) return { token: issued };
    const token =
      keyThumbprint === undefined
        ? issued
        : await boundTokenOf(context, issued, { grant, keyThumbprint });
    await recordUse(context, grant, context.clock.now());
    return { token };
  });
  return answerOf(outcome);
}

/**
 * Rotates a refresh token under its grant's organization and tree, and moves the grant's last use.
 * A family bound to a DPoP key rotates only with a proof by that key, and gives access tokens bound
 * to it. A token used a second time is a replay: its family ends, the bearer family of one code's
 * redemption alone and a bound family with every other of its grant and key, and the request is
 * refused. A grant past its end, or not used within its organization's idle timeout, as the
 * organization sets them now, is revoked, by one conditional write for a lapse, and its descendants
 * and families end with it. Each such end is kept, though the request is refused; any other
 * refusal rolls back, so the token stays good for a right retry.
 */
export async function rotateRefresh(
  context: PuniFamilyContext,
  request: PuniTokenRequest,
): Promise<PuniTokenResponseBody> {
  const { refresh_token: token } = request;
  if (token === undefined) return refuse('invalid_request', 'refresh_token is required');
  const outcome = await context.transactionRunner.run(async (): Promise<PuniGuardedOutcome> => {
    const before = await context.refreshTokens.stateOf(token);
    const found = before && (await context.grants.byId(before.family.grant));
    if (found === undefined) return { refusal: invalidRefresh };
    await lockTreeOf(context, found);
    const state = await context.refreshTokens.stateOf(token);
    const grant = await context.grants.byId(found.id);
    const isLive = state?.family.state === 'active' && grant?.state === 'active';
    if (state === undefined || grant?.client !== context.client || !isLive) {
      return { refusal: invalidRefresh };
    }
    const { keyThumbprint } = state.family;
    // A bound token is used only by its key, so a replay is told by a proof of that key too.
    if (keyThumbprint !== undefined)
      await spendProof(context, await proofOf(context, keyThumbprint));
    if (state.spentAt !== undefined) {
      await endFamily(context, state.family, grant);
      return { refusal: invalidRefresh };
    }
    const now = context.clock.now();
    const { current, unusedSince } = await underPolicyOf(context, grant, now);
    if (current.expiresAt <= now) {
      // Its end revokes it, as a lapse does, and so removes its consent row in this transaction.
      await revokeGrantTree(context, grant);
      return {
        refusal: { error: 'invalid_grant', error_description: `the grant ${grant.id} has ended` },
      };
    }
    if (isIdleLapsed(current, now)) {
      if ((await context.grants.lapse({ id: grant.id, at: now, unusedSince })) === 'live') {
        return { refusal: invalidRefresh };
      }
      await revokeGrantTree(context, { ...grant, state: 'revoked' });
      return { refusal: lapsedRefusal(grant) };
    }
    // The tokens end by the shortened lifetime, which the last use then stores.
    const byId = (id: PuniGrantId) =>
      id === grant.id ? Promise.resolve(current) : context.grants.byId(id);
    const issued = await refresh({ ...context, grants: { ...context.grants, byId } }, request);
    const answer =
      keyThumbprint === undefined
        ? issued
        : await boundTokenOf(context, issued, { grant: current, keyThumbprint });
    // Last, so that a lapse that commits while this runs is found by the conditional write.
    await recordUse(context, current, now);
    return { token: answer };
  });
  return answerOf(outcome);
}

export interface PuniTokenRevocationPorts extends PuniFamilyEndPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly grants: PuniTreeRevocationPorts['grants'] & Pick<PuniGrantRepository, 'byId'>;
  readonly refreshTokens: PuniFamilyEndPorts['refreshTokens'] &
    Pick<PuniRefreshTokenRepository, 'stateOf'>;
  readonly subjectTokens: PuniSubjectTokenVerifier;
}

const unsupportedTokenType: PuniNamedErrorBody = {
  error: 'unsupported_token_type',
  error_description: 'auth revokes refresh tokens alone; an access token lives 5 minutes',
};

/**
 * RFC 7009: ends the family of a refresh token of `client`, as a replay ends it, by the same function
 * under the same locks, its descendants with it. A token unknown or of another client changes
 * nothing and is answered as one revoked; an access token of auth is refused as a type it does not
 * revoke. Auth's keys are read through the outer adapter, so before the transaction.
 */
export async function revokeToken(
  ports: PuniTokenRevocationPorts,
  { token, client }: { readonly token: string; readonly client: string },
): Promise<{ readonly refusal: PuniNamedErrorBody } | undefined> {
  if ((await ports.subjectTokens.claimsOf(token)) !== undefined) {
    return { refusal: unsupportedTokenType };
  }
  await ports.transactionRunner.run(async () => {
    const before = await ports.refreshTokens.stateOf(token);
    const found = before && (await ports.grants.byId(before.family.grant));
    if (found === undefined) return;
    await lockTreeOf(ports, found);
    const state = await ports.refreshTokens.stateOf(token);
    const grant = await ports.grants.byId(found.id);
    if (state?.family.state !== 'active' || grant?.client !== client) return;
    await endFamily(ports, state.family, grant);
  });
  return undefined;
}
