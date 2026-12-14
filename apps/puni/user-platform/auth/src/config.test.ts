import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

async function makeSettings(): Promise<Record<string, string>> {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createTestStorePath, makeTestSettings } = await import('./auth.test-host');
  return makeTestSettings(createTestStorePath());
}

function startAuth(settings: Readonly<Record<string, string>>) {
  return Bun.spawn([process.execPath, join(import.meta.dir, 'main.ts')], {
    env: { PATH: process.env['PATH'] ?? '', ...settings },
    stdout: 'pipe',
    stderr: 'pipe',
  });
}

/** What auth, started as its own process with `settings`, says as it exits, which it must. */
async function readRefusal(settings: Readonly<Record<string, string>>): Promise<string> {
  const auth = startAuth(settings);
  const stuck = setTimeout(() => {
    auth.kill();
  }, 10_000);
  const said = await auth.stderr.text();
  expect(await auth.exited).toBe(1);
  clearTimeout(stuck);
  return said;
}

const without = (settings: Readonly<Record<string, string>>, name: string) =>
  Object.fromEntries(Object.entries(settings).filter(([each]) => each !== name));

describe('[p20] the settings auth starts with', () => {
  test.each([
    'PUNI_AUTH_URL',
    'PUNI_AUTH_SECRET',
    'PUNI_AUTH_SCIM_HASH_SECRET',
    'PUNI_STORE_FILE',
    'PUNI_SECRET_AUTH__COLUMN_KEY__V1',
  ])('stop start-up naming %s where it is missing', async (name) => {
    const settings = await makeSettings();
    const said = await readRefusal(without(settings, name));
    expect(said).toMatch(new RegExp(`^auth cannot start: .*${name} is not set`, 'u'));
    for (const [other, value] of Object.entries(settings)) {
      if (other !== name) expect(said).not.toContain(other);
      expect(said).not.toContain(value);
    }
  });

  test('name every missing one at once', async () => {
    const said = await readRefusal({});
    for (const name of ['PUNI_AUTH_URL', 'PUNI_AUTH_SECRET', 'PUNI_AUTH_SCIM_HASH_SECRET']) {
      expect(said).toContain(`${name} is not set`);
    }
  });

  test.each(['GOOGLE', 'GITHUB', 'MICROSOFT'])(
    "stop start-up naming the missing half of %s's client",
    async (provider) => {
      const settings = await makeSettings();
      const id = `PUNI_AUTH_${provider}_CLIENT_ID`;
      const secret = `PUNI_AUTH_${provider}_CLIENT_SECRET`;
      expect(await readRefusal({ ...settings, [id]: 'hunter2' })).toMatch(
        new RegExp(`${secret} is not set and must be given, since ${id} needs it\\s*$`, 'u'),
      );
      const said = await readRefusal({ ...settings, [secret]: 'hunter2' });
      expect(said).toContain(`${id} is not set and must be given, since ${secret} needs it`);
      expect(said).not.toContain('hunter2');
    },
  );

  test('ask for the URL of a PostgreSQL store, and for no file', async () => {
    const settings = { ...(await makeSettings()), PUNI_STORE_DIALECT: 'postgres' };
    const said = await readRefusal(without(settings, 'PUNI_STORE_FILE'));
    expect(said).toContain('PUNI_STORE_URL is not set');
    expect(said).not.toContain('PUNI_STORE_FILE');
  });

  test('refuse an address with a path, which would move every route', async () => {
    const settings = { ...(await makeSettings()), PUNI_AUTH_URL: 'https://auth.example.test/x' };
    expect(await readRefusal(settings)).toContain('PUNI_AUTH_URL must be the http or https origin');
  });

  test('refuse a trusted origin that would let the form of a SAML sign-in go to any host', async () => {
    const settings = {
      ...(await makeSettings()),
      BETTER_AUTH_TRUSTED_ORIGINS: 'https://app-*.example.test,https://*',
    };
    expect(await readRefusal(settings)).toContain('the trusted origin https://* cannot be named');
  });

  test('let it start and answer when all are given, and not on a port in use', async () => {
    const auth = startAuth({ ...(await makeSettings()), PUNI_AUTH_PORT: '0' });
    try {
      const { value } = await auth.stdout.getReader().read();
      const port = /^auth: listening on port (\d+)\n$/u.exec(new TextDecoder().decode(value))?.[1];
      const answer = await fetch(`http://localhost:${String(port)}/health`);
      expect(await answer.json()).toEqual({ status: 'ok' });

      const second = { ...(await makeSettings()), PUNI_AUTH_PORT: String(port) };
      expect(await readRefusal(second)).toMatch(/^auth cannot start: .*port/u);
    } finally {
      auth.kill();
      await auth.exited;
    }
  });
});
