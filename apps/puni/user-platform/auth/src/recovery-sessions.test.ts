import { expect, test } from 'bun:test';

test('[p10] a request asks of a recovery session by its route: the SSO settings of its organization, its confirmation, its end, a read of itself, or anything else', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { recoveryAdmissionOf } = await import('./recovery-sessions');
  const organization = 'org-1';
  const cases = [
    [
      '/organizations/:organization/sso-connections/:connection',
      { asks: 'sso-settings', organization },
    ],
    ['/organizations/:organization/enforcement', { asks: 'sso-settings', organization }],
    ['/organizations/:organization/rollout/grace-date', { asks: 'sso-settings', organization }],
    ['/organizations/:organization/recovery/confirmation', { asks: 'confirmation' }],
    ['/organizations/:organization/recovery', { asks: 'ending' }],
    ['/organizations/:organization/session-policy', { asks: 'anything' }],
    ['/organizations/:organization/selection', { asks: 'anything' }],
    ['/link-prompts', { asks: 'anything' }],
    ['/delegations', { asks: 'anything' }],
    ['/organizations/:organization/delegations/:delegation/revocation', { asks: 'anything' }],
  ] as const;
  for (const [route, admission] of cases) {
    const path = route.replace(':organization', organization);
    for (const method of ['GET', 'POST']) {
      expect([route, recoveryAdmissionOf({ method, route, path, organization })]).toEqual([
        route,
        admission,
      ]);
    }
  }
  const ofAuth = (path: string, method = 'POST') =>
    recoveryAdmissionOf({
      method,
      route: '/api/auth/*',
      path: `/api/auth${path}`,
      organization: undefined,
    });
  expect(ofAuth('/sign-out')).toEqual({ asks: 'ending' });
  // Its pages read the session first; only that plain read is its own, and no other of better-auth's.
  expect(ofAuth('/get-session', 'GET')).toEqual({ asks: 'own-session' });
  expect(ofAuth('/get-session', 'POST')).toEqual({ asks: 'anything' });
  expect(ofAuth('/list-sessions', 'GET')).toEqual({ asks: 'anything' });
  expect(ofAuth('/organization/get-full-organization', 'GET')).toEqual({ asks: 'anything' });
  expect(ofAuth('/passkey/list-user-passkeys', 'GET')).toEqual({ asks: 'anything' });
  expect(ofAuth('/update-user')).toEqual({ asks: 'anything' });
  // A recovery's session revokes no token: revocation is no SSO setting.
  expect(ofAuth('/oauth/revoke')).toEqual({ asks: 'anything' });
  expect(ofAuth('/organization/invite-member')).toEqual({ asks: 'anything' });
});
