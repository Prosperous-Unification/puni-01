import { describe, expect, test } from 'bun:test';
import type { PuniMembershipFacts } from './index';

async function reasonOf(facts: PuniMembershipFacts) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { membershipRefusalReason } = await import('./index');
  return membershipRefusalReason(facts);
}

describe('[p10] the rules of a membership change', () => {
  test('an owner or admin removes a member and changes their role; a member does neither', async () => {
    for (const change of ['remove', 'change-role'] as const) {
      const asked = { change, memberRole: 'member', newRole: 'admin', owners: 1 } as const;
      expect(await reasonOf({ ...asked, actorRole: 'owner' })).toBeUndefined();
      expect(await reasonOf({ ...asked, actorRole: 'admin' })).toBeUndefined();
      expect(await reasonOf({ ...asked, actorRole: 'member' })).toBe('not-permitted');
      expect(await reasonOf({ ...asked, actorRole: undefined })).toBe('not-permitted');
    }
  });

  test("only an owner touches an owner's membership or makes one", async () => {
    const byAdmin = { actorRole: 'admin', owners: 2 } as const;
    expect(await reasonOf({ ...byAdmin, change: 'remove', memberRole: 'owner' })).toBe(
      'not-permitted',
    );
    const promoting = { change: 'change-role', memberRole: 'admin', newRole: 'owner' } as const;
    expect(await reasonOf({ ...byAdmin, ...promoting })).toBe('not-permitted');
    expect(await reasonOf({ ...byAdmin, ...promoting, actorRole: 'owner' })).toBeUndefined();
  });

  test('the last owner is neither removed, demoted nor let leave; one of two is', async () => {
    const owner = { actorRole: 'owner', memberRole: 'owner' } as const;
    const changes = [
      { change: 'remove' },
      { change: 'leave' },
      { change: 'change-role', newRole: 'admin' },
    ] as const;
    for (const change of changes) {
      expect(await reasonOf({ ...owner, ...change, owners: 1 })).toBe('last-owner');
      expect(await reasonOf({ ...owner, ...change, owners: 2 })).toBeUndefined();
    }
    const staying = { ...owner, change: 'change-role', newRole: 'owner', owners: 1 } as const;
    expect(await reasonOf(staying)).toBeUndefined();
  });

  test('a change of a member who is none is refused by name', async () => {
    const asked = { change: 'remove', actorRole: 'owner', owners: 1 } as const;
    expect(await reasonOf(asked)).toBe('member-not-found');
  });

  test('only an owner deletes the organization', async () => {
    const asked = { change: 'delete-organization', owners: 1 } as const;
    expect(await reasonOf({ ...asked, actorRole: 'owner' })).toBeUndefined();
    expect(await reasonOf({ ...asked, actorRole: 'admin' })).toBe('not-permitted');
  });

  test('a demotion is a change to a role that leaves out a permission of the one before', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { isDemotion } = await import('./index');
    expect(isDemotion('owner', 'admin')).toBe(true);
    expect(isDemotion('admin', 'member')).toBe(true);
    expect(isDemotion('owner', 'member')).toBe(true);
    expect(isDemotion('member', 'admin')).toBe(false);
    expect(isDemotion('admin', 'owner')).toBe(false);
    expect(isDemotion('admin', 'admin')).toBe(false);
  });
});
