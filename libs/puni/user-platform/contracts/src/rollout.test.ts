import { expect, test } from 'bun:test';

test('[p10] a rollout move names one of the three states', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { readRolloutMove } = await import('./index');
  expect(readRolloutMove({ state: 'available', more: 1 })).toEqual({
    value: { state: 'available' },
  });
  expect(readRolloutMove({ state: 'on' }).problem).toContain('state must be');
  expect(readRolloutMove(undefined).problem).toBeDefined();
});

test('[p10] a grace date is an ISO date and time, or null to clear it', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { readGraceDateRequest } = await import('./index');
  expect(readGraceDateRequest({ graceDate: '2026-12-31T00:00:00.000Z' })).toEqual({
    value: { graceDate: new Date('2026-12-31T00:00:00.000Z') },
  });
  expect(readGraceDateRequest({ graceDate: null })).toEqual({ value: { graceDate: null } });
  expect(readGraceDateRequest({ graceDate: 'next week' }).problem).toBeDefined();
  expect(readGraceDateRequest({}).problem).toBeDefined();
});

test('[p10] a re-authentication carries a password, which no problem text repeats', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { readReauthenticationRequest } = await import('./index');
  expect(readReauthenticationRequest({ password: 'correct horse' })).toEqual({
    value: { password: 'correct horse' },
  });
  expect(readReauthenticationRequest({ password: '' }).problem).toBeDefined();
  expect(readReauthenticationRequest({ password: 42 }).problem).not.toContain('42');
});

test('[p10] a recovery starts with a passkey answer and is confirmed by the mailed token', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { readRecoveryConfirmation, readRecoveryRequest } = await import('./index');
  const response = {
    id: 'credential',
    rawId: 'credential',
    response: { clientDataJSON: 'client', authenticatorData: 'data', signature: 'signed' },
    clientExtensionResults: {},
    type: 'public-key' as const,
  };
  expect(readRecoveryRequest({ response, more: 1 })).toEqual({ value: { response } });
  expect(
    readRecoveryRequest({ response: { ...response, type: 'password' } }).problem,
  ).toBeDefined();
  expect(readRecoveryRequest({ response: 'credential' }).problem).toBeDefined();
  expect(readRecoveryConfirmation({ token: 'mailed' })).toEqual({ value: { token: 'mailed' } });
  expect(readRecoveryConfirmation({ token: '' }).problem).toBeDefined();
});
