import { describe, expect, test } from 'bun:test';

const thumbprint = 'NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs';

describe('[p20] what a device request asks of auth', () => {
  test('is read from a form, with the targets split and the lifetime a number', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readDeviceRequest } = await import('./index');
    const given = {
      client_id: 'client-1',
      dpop_jkt: thumbprint,
      new_agent_name: 'Builder',
      targets: 'org:a/mcp:demo  org:a/mcp:docs',
      lifetime_seconds: '3600',
      host_name: 'laptop.example.test',
    };
    // Each target is checked as it is read, which the plain texts here do not show.
    expect(readDeviceRequest(given)).toEqual<unknown>({
      value: {
        dpopJkt: thumbprint,
        agent: undefined,
        newAgentName: 'Builder',
        targets: ['org:a/mcp:demo', 'org:a/mcp:docs'],
        lifetimeSeconds: 3600,
        hostName: 'laptop.example.test',
      },
    });
  });

  test('may last 30 days, and no longer', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readDeviceRequest } = await import('./index');
    const asked = { dpop_jkt: thumbprint, agent: 'agent-1' };
    expect(readDeviceRequest({ ...asked, lifetime_seconds: '2592000' }).value).toMatchObject({
      lifetimeSeconds: 2_592_000,
    });
    expect(readDeviceRequest({ ...asked, lifetime_seconds: '2592001' }).problem).toBe(
      'lifetime_seconds: a delegation lasts at most 2592000 seconds, 30 days',
    );
  });

  test('lasts 24 hours where it names no lifetime', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readDeviceRequest } = await import('./index');
    const read = readDeviceRequest({ dpop_jkt: thumbprint, agent: 'agent-1' });
    expect(read.value).toMatchObject({ agent: 'agent-1', targets: [], lifetimeSeconds: 86_400 });
  });

  test.each([
    [{ agent: 'agent-1' }, /dpop_jkt/u],
    [{ agent: 'agent-1', dpop_jkt: 'short' }, /dpop_jkt/u],
    [{ dpop_jkt: thumbprint }, /agent/u],
    [{ dpop_jkt: thumbprint, agent: 'agent-1', new_agent_name: 'Builder' }, /agent/u],
    [{ dpop_jkt: thumbprint, agent: 'agent-1', targets: 'mcp:demo' }, /targets/u],
    [{ dpop_jkt: thumbprint, agent: 'agent-1', lifetime_seconds: '0' }, /lifetime_seconds/u],
    [{ dpop_jkt: thumbprint, agent: 'agent-1', lifetime_seconds: '2678400' }, /30 days/u],
  ])('is refused naming what is wrong: %p', async (given, named) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readDeviceRequest } = await import('./index');
    expect(readDeviceRequest(given).problem).toMatch(named);
  });
});
