import { randomUUID } from 'node:crypto';
import { expect, onTestFinished, spyOn, test } from 'bun:test';
import type { PuniDomainClaim, PuniDnsAnswer } from '@puni-monorepo/user-platform-ports';
import {
  createTestDnsResolver,
  describeOnEachDialect,
  sendWithinMachine,
} from '@puni-monorepo/user-platform-testing';
import type { PuniTestBrowser } from './auth.test-host';

const dayMs = 86_400_000;

interface ClaimBody {
  readonly domain: string;
  readonly state: string;
  readonly challenge: string;
  readonly recordName: string;
}

/** Auth over a test resolver whose TXT records the test changes, with Flow 1's fixtures in it. */
async function openFlow(dialect: 'sqlite' | 'postgres', more: Record<string, string> = {}) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openTestAuth } = await import('./auth.test-host');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openMembershipFlow } = await import('./membership-flow.test-host');
  const txt = new Map<string, readonly string[]>();
  const resolver = createTestDnsResolver({ txt });
  const lookups = new Map<string, () => void>();
  const dnsResolver = {
    ...resolver,
    async txt(name: string): Promise<PuniDnsAnswer> {
      const answer = await resolver.txt(name);
      lookups.get(name)?.();
      return answer;
    },
  };
  const auth = await openTestAuth({
    dialect,
    more,
    outbound: { dnsResolver, transport: sendWithinMachine },
  });
  const flow = await openMembershipFlow(auth);
  for (const [name, records] of flow.fixtures.txtRecords) txt.set(name, records);
  const ask = async (browser: PuniTestBrowser, path: string, body?: object) => {
    const answer = await browser.ask('POST', path, body && { ...body });
    const answered: unknown = await answer.json();
    return { status: answer.status, body: answered };
  };
  const { adapter } = await auth.auth.$context;
  return {
    auth,
    flow,
    txt,
    /** Settles once auth next asks DNS for `name`, after it has the answer. */
    lookedUp: (name: string) =>
      new Promise<void>((resolve) => {
        lookups.set(name, resolve);
      }),
    claim: (browser: PuniTestBrowser, organization: string, domain: string) =>
      ask(browser, `/organizations/${organization}/domains`, { domain }),
    verify: (browser: PuniTestBrowser, organization: string, domain: string) =>
      ask(browser, `/organizations/${organization}/domains/${domain}/verification`),
    publish: ({ recordName, challenge }: ClaimBody) => {
      txt.set(recordName, [...(txt.get(recordName) ?? []), challenge]);
    },
    readClaim: (organization: string, domain: string) =>
      auth.store.domainClaims.byKey({ organization, domain }),
    writeClaim: (claim: PuniDomainClaim) => auth.store.domainClaims.replace(claim),
    /** A connection of `organization` at `domain`, as the SSO plugin writes it. */
    addConnection: async (organization: string, domain: string, verified = false) => {
      const providerId = randomUUID();
      await adapter.create({
        model: 'ssoProvider',
        // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
        data: {
          providerId,
          organizationId: organization,
          userId: flow.fixtures.automatic.owner.id,
          issuer: 'https://idp.example.test',
          domain,
          domainVerified: verified,
        },
      });
      return providerId;
    },
    isConnectionVerified: async (providerId: string) => {
      const where = [{ field: 'providerId', value: providerId }];
      const row = await adapter.findOne<{ domainVerified: boolean }>({
        model: 'ssoProvider',
        where,
      });
      return row?.domainVerified;
    },
  };
}

const newDomain = () => `domain-${randomUUID().slice(0, 8)}.example`;

const claimOf = ({ body }: { readonly body: unknown }) => body as ClaimBody;

describeOnEachDialect("auth's verified domains", (dialect) => {
  test('[p10] an owner or admin proves a domain by its TXT record, which marks its connections verified; a member may not', async () => {
    const domains = await openFlow(dialect);
    const { organization, admin, member } = domains.flow.fixtures.automatic;
    const byAdmin = await domains.auth.signInWithPassword(admin);
    const domain = newDomain();
    const claimed = await domains.claim(byAdmin, organization.id, domain.toUpperCase());
    expect(claimed).toMatchObject({ status: 200, body: { domain, state: 'pending' } });
    const claim = claimOf(claimed);
    expect(claim.recordName).toBe(`_puni-challenge.${domain}`);
    expect(new TextEncoder().encode(claim.challenge).length).toBeLessThanOrEqual(255);
    const connection = await domains.addConnection(organization.id, domain);

    const early = await domains.verify(byAdmin, organization.id, domain);
    expect(early).toMatchObject({ status: 409, body: { error: 'challenge-not-found' } });
    domains.txt.set(claim.recordName, ['v=spf1 -all', `${'x'.repeat(255)}${claim.challenge}`]);
    const proved = await domains.verify(byAdmin, organization.id, domain);
    expect(proved).toMatchObject({ status: 200, body: { domain, state: 'verified' } });
    expect(await domains.readClaim(organization.id, domain)).toMatchObject({ state: 'verified' });
    expect(await domains.isConnectionVerified(connection)).toBe(true);

    const byMember = await domains.auth.signInWithPassword(member);
    const refused = await domains.claim(byMember, organization.id, newDomain());
    expect(refused).toMatchObject({ status: 403, body: { error: 'not-permitted' } });
    expect((await domains.verify(byMember, organization.id, domain)).status).toBe(403);
  });

  test('[p10] a Google sign-in proves no domain, and an owner signed in by Google proves one by TXT', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { openLinkingFlow, socialClients } = await import('./linking-flow.test-host');
    const domains = await openFlow(dialect, socialClients);
    const linking = await openLinkingFlow(domains.auth, dialect);
    const domain = newDomain();
    const { organization } = domains.flow.fixtures.inviteOnly;
    const { browser, outcome } = await linking.signIn('google', `boss@${domain}`);
    expect(outcome).toBe('/in');
    const boss = await linking.findPerson(`boss@${domain}`);
    await domains.auth.join({ organization: organization.id, person: boss.id, role: 'owner' });
    const claim = claimOf(await domains.claim(browser, organization.id, domain));
    expect(claim.state).toBe('pending');
    await linking.signIn('google', `colleague@${domain}`, { id: 2 });
    expect(await domains.readClaim(organization.id, domain)).toMatchObject({ state: 'pending' });
    expect(await domains.auth.store.domainClaims.verifiedClaimOf(domain)).toBeUndefined();
    domains.publish(claim);
    const proved = await domains.verify(browser, organization.id, domain);
    expect(proved).toMatchObject({ status: 200, body: { state: 'verified' } });
  });

  test("[p10] the SSO plugin's domain routes answer 404", async () => {
    const domains = await openFlow(dialect);
    const byOwner = await domains.auth.signInWithPassword(domains.flow.fixtures.automatic.owner);
    for (const path of ['/sso/request-domain-verification', '/sso/verify-domain']) {
      const answer = await byOwner.send('POST', path, { providerId: 'any' });
      expect([path, answer.status]).toEqual([path, 404]);
    }
  });

  test("[p10] a second organization's proof is refused by name and re-checks the holder, whose missing record starts its clock", async () => {
    const domains = await openFlow(dialect);
    const holder = domains.flow.fixtures.automatic;
    const { organization, admin } = domains.flow.fixtures.inviteOnly;
    const byAdmin = await domains.auth.signInWithPassword(admin);
    const claim = claimOf(await domains.claim(byAdmin, organization.id, holder.domain));
    expect(claim.state).toBe('pending');
    const held = domains.txt.get(claim.recordName) ?? [];
    domains.txt.set(claim.recordName, [claim.challenge]);
    const refused = await domains.verify(byAdmin, organization.id, holder.domain);
    expect(refused).toMatchObject({ status: 409, body: { error: 'domain-held' } });
    const rechecked = await domains.readClaim(holder.organization.id, holder.domain);
    expect(rechecked).toMatchObject({ state: 'verified' });
    expect(rechecked?.missingSince).toBeInstanceOf(Date);
    expect(await domains.readClaim(organization.id, holder.domain)).toMatchObject({
      state: 'pending',
    });

    domains.txt.set(claim.recordName, [...held, claim.challenge]);
    expect((await domains.verify(byAdmin, organization.id, holder.domain)).status).toBe(409);
    const found = await domains.readClaim(holder.organization.id, holder.domain);
    expect(found?.missingSince).toBeUndefined();
  });

  test('[p10] the daily job lapses a record missing for 7 days and unmarks its connections; another organization may then prove it', async () => {
    const domains = await openFlow(dialect);
    const holder = domains.flow.fixtures.automatic;
    const kept = domains.flow.fixtures.inviteOnly;
    const claim = await domains.readClaim(holder.organization.id, holder.domain);
    if (claim === undefined) throw new Error('the fixture holds no claim');
    await domains.writeClaim({ ...claim, missingSince: new Date(Date.now() - 8 * dayMs) });
    const connection = await domains.addConnection(holder.organization.id, holder.domain, true);
    domains.txt.delete(`_puni-challenge.${holder.domain}`);
    const keptClaim = await domains.readClaim(kept.organization.id, kept.domain);
    if (keptClaim === undefined) throw new Error('the fixture holds no claim');
    const recently = new Date(Date.now() - dayMs);
    await domains.writeClaim({ ...keptClaim, missingSince: recently });
    domains.txt.delete(`_puni-challenge.${kept.domain}`);

    expect(await domains.auth.checkDomains()).toEqual({
      found: 0,
      missing: 1,
      lapsed: 1,
      changed: 0,
    });
    expect(await domains.readClaim(holder.organization.id, holder.domain)).toMatchObject({
      state: 'lapsed',
    });
    expect(await domains.isConnectionVerified(connection)).toBe(false);
    expect(await domains.readClaim(kept.organization.id, kept.domain)).toEqual({
      ...keptClaim,
      missingSince: recently,
    });
    const activity = await domains.flow.readActivity(holder.organization.id);
    expect(activity.at(-1)).toMatchObject({ actor: { kind: 'system' }, action: 'domain.lapse' });

    const byAdmin = await domains.auth.signInWithPassword(kept.admin);
    const other = claimOf(await domains.claim(byAdmin, kept.organization.id, holder.domain));
    domains.publish(other);
    const proved = await domains.verify(byAdmin, kept.organization.id, holder.domain);
    expect(proved).toMatchObject({ status: 200, body: { state: 'verified' } });
  });

  test('[p10] of two organizations that prove one domain at once, one holds it and the other is refused by name', async () => {
    const domains = await openFlow(dialect);
    const { automatic, inviteOnly } = domains.flow.fixtures;
    const domain = newDomain();
    const provers = [
      {
        organization: automatic.organization.id,
        browser: await domains.auth.signInWithPassword(automatic.admin),
      },
      {
        organization: inviteOnly.organization.id,
        browser: await domains.auth.signInWithPassword(inviteOnly.admin),
      },
    ];
    for (const { organization, browser } of provers) {
      domains.publish(claimOf(await domains.claim(browser, organization, domain)));
    }
    await domains.flow.openConnections(2);
    const { domainClaims } = domains.flow.membershipPorts;
    domains.flow.meetAt(domains.flow.createMeeting(2), domainClaims, 'replace');
    const answers = await Promise.all(
      provers.map(({ organization, browser }) => domains.verify(browser, organization, domain)),
    );
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(answers.map(domains.flow.errorOf).filter(Boolean)).toEqual(['domain-held']);
    const claims = await Promise.all(
      provers.map(({ organization }) => domains.readClaim(organization, domain)),
    );
    expect(claims.map((claim) => claim?.state).sort()).toEqual(['pending', 'verified']);
  });

  test('[p10] a fresh proof at the same time as the daily lapse leaves the domain verified', async () => {
    const domains = await openFlow(dialect);
    const { organization, domain, owner } = domains.flow.fixtures.automatic;
    const claim = await domains.readClaim(organization.id, domain);
    if (claim === undefined) throw new Error('the fixture holds no claim');
    await domains.writeClaim({ ...claim, missingSince: new Date(Date.now() - 8 * dayMs) });
    const recordName = `_puni-challenge.${domain}`;
    domains.txt.delete(recordName);
    const byOwner = await domains.auth.signInWithPassword(owner);
    await domains.flow.openConnections(2);
    // The lapse waits to write until the proof is answered, as where nothing held it back.
    const { promise: proofAnswered, resolve: answerProof } = Promise.withResolvers<undefined>();
    const { domainClaims } = domains.flow.membershipPorts;
    const replace = domainClaims.replace.bind(domainClaims);
    const spy = spyOn(domainClaims, 'replace').mockImplementation(async (written) => {
      if (written.state === 'lapsed') await Promise.race([proofAnswered, Bun.sleep(300)]);
      return replace(written);
    });
    onTestFinished(() => {
      spy.mockRestore();
    });
    // Started by hand, after the connections are open, since they count every client.
    const jobAsked = domains.lookedUp(recordName);
    const job = domains.auth.checkDomains();
    await jobAsked;
    domains.txt.set(recordName, [claim.challenge]);
    const proof = domains.verify(byOwner, organization.id, domain).finally(() => {
      answerProof(undefined);
    });
    const [proved] = await Promise.all([proof, job]);
    expect(proved).toMatchObject({ status: 200, body: { state: 'verified' } });
    expect(await domains.readClaim(organization.id, domain)).toEqual({
      ...claim,
      missingSince: undefined,
    });
  });
});
