import { describe, expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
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
    'PUNI_AUTH_CHALLENGE_TOKEN',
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

  test('ask for the address of the SMTP server and the sender, where mail goes by SMTP', async () => {
    const settings = { ...(await makeSettings()), PUNI_EMAIL_TRANSPORT: 'smtp' };
    const said = await readRefusal(settings);
    for (const name of ['PUNI_EMAIL_SMTP_URL', 'PUNI_EMAIL_FROM']) {
      expect(said).toContain(
        `${name} is not set and must be given, since the email transport smtp needs it`,
      );
    }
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

  test('stop start-up naming each claim auth reserves that a resource configuration sets', async () => {
    const resources = {
      'https://mcp.example.test/mcp': { claims: { tier: 'gold', sub_profile: 'user' } },
      'https://notes.example.test/mcp': { claims: { puni_fence: 9 } },
    };
    const settings = { ...(await makeSettings()), PUNI_AUTH_RESOURCES: JSON.stringify(resources) };
    const said = await readRefusal(settings);
    expect(said).toMatch(
      /^auth cannot start: .*PUNI_AUTH_RESOURCES must be claims auth does not reserve/u,
    );
    expect(said).toContain('sub_profile of https://mcp.example.test/mcp');
    expect(said).toContain('puni_fence of https://notes.example.test/mcp');
    expect(said).not.toContain('tier');
  });

  test('stop start-up where the gateway is no resource whose server introspects its tokens', async () => {
    const gateway = 'https://gw.example.test';
    const named = { PUNI_AUTH_GATEWAY_URL: gateway };
    const unnamed = { ...(await makeSettings()), ...named };
    const expected = `PUNI_AUTH_RESOURCES is not set and must be one that names ${gateway} with an introspectionClient`;
    expect(await readRefusal(unnamed)).toContain(expected);
    const resources = { [gateway]: { claims: {} } };
    const withoutClient = { ...unnamed, PUNI_AUTH_RESOURCES: JSON.stringify(resources) };
    expect(await readRefusal(withoutClient)).toContain(
      `PUNI_AUTH_RESOURCES must be one that names ${gateway} with an introspectionClient`,
    );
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

describe('[p20] where auth sends mail', () => {
  test('is an outbox, in the temporary directory where none is named', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readAuthSettings } = await import('./settings');
    const settings = await makeSettings();
    expect(readAuthSettings(settings).email).toEqual({
      transport: 'outbox',
      directory: join(tmpdir(), 'puni-auth-outbox'),
    });
    const named = { ...settings, PUNI_EMAIL_OUTBOX: '/var/mail/puni' };
    expect(readAuthSettings(named).email).toEqual({
      transport: 'outbox',
      directory: '/var/mail/puni',
    });
  });

  test('is the SMTP server named, from the sender named', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readAuthSettings } = await import('./settings');
    const smtp = {
      PUNI_EMAIL_TRANSPORT: 'smtp',
      PUNI_EMAIL_SMTP_URL: 'smtps://mail.example.test:465',
      PUNI_EMAIL_FROM: 'auth@puni.example',
    };
    expect(readAuthSettings({ ...(await makeSettings()), ...smtp }).email).toEqual({
      transport: 'smtp',
      url: 'smtps://mail.example.test:465',
      from: 'auth@puni.example',
    });
  });
});
