import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

/** Every setting the mcp app needs, with a key made for the test; nothing serves at either origin. */
async function makeSettings(): Promise<Record<string, string>> {
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
  const { privateKey } = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', privateKey);
  return {
    PUNI_MCP_URL: 'http://mcp.example.test',
    PUNI_MCP_PORT: '0',
    PUNI_AUTH_URL: 'http://auth.example.test',
    PUNI_MCP_CLIENT_ID: 'mcp-server',
    PUNI_MCP_CLIENT_KEY: JSON.stringify({ kty, crv, x, y, d }),
  };
}

/** What the mcp app, started as its own process with `settings`, says as it exits, which it must. */
async function readRefusal(settings: Readonly<Record<string, string>>): Promise<string> {
  const mcp = Bun.spawn([process.execPath, join(import.meta.dir, 'main.ts')], {
    env: { PATH: process.env['PATH'] ?? '', ...settings },
    stdout: 'ignore',
    stderr: 'pipe',
  });
  const stuck = setTimeout(() => {
    mcp.kill();
  }, 10_000);
  const said = await mcp.stderr.text();
  expect(await mcp.exited).toBe(1);
  clearTimeout(stuck);
  return said;
}

const without = (settings: Readonly<Record<string, string>>, name: string) =>
  Object.fromEntries(Object.entries(settings).filter(([each]) => each !== name));

describe('[p20] the settings the mcp app starts with', () => {
  test.each(['PUNI_MCP_URL', 'PUNI_AUTH_URL', 'PUNI_MCP_CLIENT_ID', 'PUNI_MCP_CLIENT_KEY'])(
    'stop start-up naming %s where it is missing',
    async (name) => {
      const settings = await makeSettings();
      const said = await readRefusal(without(settings, name));
      expect(said).toMatch(new RegExp(`^mcp cannot start: .*${name} is not set`, 'u'));
      for (const [other, value] of Object.entries(settings)) {
        if (other !== name) expect(said).not.toContain(other);
        expect(said).not.toContain(value);
      }
    },
  );

  test('stop start-up naming a client key that is no private P-256 key, and repeat none of it', async () => {
    const settings = await makeSettings();
    const key = JSON.parse(settings['PUNI_MCP_CLIENT_KEY'] ?? '{}') as Record<string, string>;
    const given = JSON.stringify(
      Object.fromEntries(Object.entries(key).filter(([n]) => n !== 'd')),
    );
    const said = await readRefusal({ ...settings, PUNI_MCP_CLIENT_KEY: given });
    expect(said).toMatch(/^mcp cannot start: .*PUNI_MCP_CLIENT_KEY/u);
    expect(said).not.toContain(given);
  });
});
