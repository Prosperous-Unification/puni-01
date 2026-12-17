import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

/** Every setting the gateway needs, its client key a P-256 private JWK made for this run. */
async function makeSettings(): Promise<Record<string, string>> {
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
  const pair = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return {
    PUNI_AUTH_URL: 'http://auth.example.test',
    PUNI_GW_URL: 'https://gw.example.test',
    PUNI_GW_PORT: '0',
    PUNI_GW_CLIENT_ID: 'gateway-server',
    PUNI_SECRET_GW__CLIENT_KEY__V1: JSON.stringify({ kty, crv, x, y, d }),
  };
}

/** What the gateway, started as its own process with `settings`, says as it exits, which it must. */
async function readRefusal(settings: Readonly<Record<string, string>>): Promise<string> {
  const gateway = Bun.spawn([process.execPath, join(import.meta.dir, 'main.ts')], {
    env: { PATH: process.env['PATH'] ?? '', ...settings },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const stuck = setTimeout(() => {
    gateway.kill();
  }, 10_000);
  const said = await gateway.stderr.text();
  expect(await gateway.exited).toBe(1);
  clearTimeout(stuck);
  return said;
}

const without = (settings: Readonly<Record<string, string>>, name: string) =>
  Object.fromEntries(Object.entries(settings).filter(([each]) => each !== name));

describe('[p20] the settings the gateway starts with', () => {
  test.each([
    'PUNI_AUTH_URL',
    'PUNI_GW_URL',
    'PUNI_GW_CLIENT_ID',
    'PUNI_SECRET_GW__CLIENT_KEY__V1',
  ])('stop start-up naming %s where it is missing', async (name) => {
    const settings = await makeSettings();
    const said = await readRefusal(without(settings, name));
    expect(said).toMatch(new RegExp(`^gw cannot start: .*${name} is not set`, 'u'));
    for (const [other, value] of Object.entries(settings)) {
      if (other !== name) expect(said).not.toContain(other);
      expect(said).not.toContain(value);
    }
  });

  test('name every missing one at once', async () => {
    const said = await readRefusal({});
    for (const name of ['PUNI_AUTH_URL', 'PUNI_GW_URL', 'PUNI_GW_CLIENT_ID']) {
      expect(said).toContain(`${name} is not set`);
    }
  });

  test('refuse a client key that is no private key, repeating none of it', async () => {
    const settings = await makeSettings();
    const keyVariable = 'PUNI_SECRET_GW__CLIENT_KEY__V1';
    const publicOnly = JSON.stringify({ kty: 'EC', crv: 'P-256', x: 'hunter2x', y: 'hunter2y' });
    const said = await readRefusal({ ...settings, [keyVariable]: publicOnly });
    expect(said).toContain('the secret gw/client-key');
    expect(said).toContain('no private JWK');
    expect(said).not.toContain('hunter2');
  });

  test('refuse an origin with a path, naming the setting', async () => {
    const settings = await makeSettings();
    const said = await readRefusal({ ...settings, PUNI_GW_URL: 'https://gw.example.test/socket' });
    expect(said).toMatch(/^gw cannot start: .*PUNI_GW_URL must be/u);
  });
});
