import { describe, expect, test } from 'bun:test';

describe('[p10] the rules of a verified domain', () => {
  test('only an owner or admin manages domains', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { mayManageDomains } = await import('./index');
    expect([mayManageDomains('owner'), mayManageDomains('admin')]).toEqual([true, true]);
    expect([mayManageDomains('member'), mayManageDomains(undefined)]).toEqual([false, false]);
  });

  test('only an owner or admin decides requests to join', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { mayDecideJoinRequests } = await import('./index');
    expect([mayDecideJoinRequests('owner'), mayDecideJoinRequests('admin')]).toEqual([true, true]);
    expect([mayDecideJoinRequests('member'), mayDecideJoinRequests(undefined)]).toEqual([
      false,
      false,
    ]);
  });

  test('the challenge is published at a name of its own under the domain', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { challengeRecordNameOf } = await import('./index');
    expect(challengeRecordNameOf('acme.example')).toBe('_puni-challenge.acme.example');
  });

  test('a record counts where it equals the challenge or ends with it, as beside a 255-byte part', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { isChallengeFound, txtStringBytes } = await import('./index');
    const challenge = 'puni-domain-verification=abc';
    const full = 'x'.repeat(txtStringBytes);
    expect(isChallengeFound([challenge], challenge)).toBe(true);
    expect(isChallengeFound(['other', `${full}${challenge}`], challenge)).toBe(true);
    expect(isChallengeFound([`${challenge}-more`, 'puni-domain-verification=ab'], challenge)).toBe(
      false,
    );
    expect(isChallengeFound([], challenge)).toBe(false);
  });

  test('a lapse is due once the record has been missing for seven days', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { isLapseDue, lapseDays } = await import('./index');
    const now = new Date('2026-12-15T00:00:00Z');
    const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
    expect(lapseDays).toBe(7);
    expect(isLapseDue({ missingSince: undefined, now })).toBe(false);
    expect(isLapseDue({ missingSince: daysAgo(6.9), now })).toBe(false);
    expect(isLapseDue({ missingSince: daysAgo(7), now })).toBe(true);
  });
});
