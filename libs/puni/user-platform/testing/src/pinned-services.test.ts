import { describe, expect, test } from 'bun:test';

const services = {
  postgres: 'PUNI_TEST_POSTGRES_URL',
  keycloak: 'PUNI_TEST_KEYCLOAK_URL',
} as const;

async function loadServices() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  return import('./pinned-services');
}

describe('[p10] a service of the integration tests', () => {
  test.each(['postgres', 'keycloak'] as const)(
    'is the one CI runs, by its digest and with its health check: %s',
    async (name) => {
      const { pinnedServiceOf } = await loadServices();
      const { image, options, url } = await pinnedServiceOf(name, 'generated');
      const workflow = new URL('../../../../../.github/workflows/ci.yml', import.meta.url);
      expect(await Bun.file(workflow).text()).toContain(`image: ${image}\n`);
      expect(image).toMatch(/@sha256:[\da-f]{64}$/u);
      expect(options[0]).toBe('--health-cmd');
      expect(options[1]).toContain(' ');
      expect(url.hostname).toBe('127.0.0.1');
    },
  );

  test('is Keycloak with the administrator the variable names, their password generated', async () => {
    const { pinnedServiceOf } = await loadServices();
    const { command, settings, url } = await pinnedServiceOf('keycloak', 'generated');
    expect(command).toEqual(['start-dev']);
    expect(settings).toContain(`KC_BOOTSTRAP_ADMIN_USERNAME=${url.username}`);
    expect(settings).toContain('KC_BOOTSTRAP_ADMIN_PASSWORD=generated');
    expect(url.password).toBe('generated');
  });

  test.each(['postgres', 'keycloak'] as const)(
    'fails a suite run alone, naming Docker and the variable, where Docker is missing: %s',
    async (name) => {
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      const { runSuiteAlone } = await import('./suite-runs.test-host');
      const suite = `
import { test } from 'bun:test';
import { openTestKeycloak, runOnEachDialect } from 'library';
test('postgres', () => runOnEachDialect(async () => undefined));
test('keycloak', () => openTestKeycloak());
`;
      const { exitCode, report } = await runSuiteAlone(suite, {
        PATH: '/nowhere',
        PUNI_TEST_DIALECT: 'postgres',
        PUNI_TEST_POSTGRES_URL: undefined,
        PUNI_TEST_KEYCLOAK_URL: undefined,
      });
      expect(exitCode).not.toBe(0);
      expect(report).toContain(
        `Docker is needed to start ${name} and no docker is on PATH: install and start Docker, or name a running ${name} in ${services[name]}`,
      );
    },
  );

  test('is left to its owner unless that process is known to be gone', async () => {
    const { isOwnerGone, readOwner } = await loadServices();
    const own = await readOwner();
    const [boot = '', namespace = '', id = '', started = ''] = own.split(' ');
    expect(id).toBe(String(process.pid));
    const ended = Bun.spawn(['true']);
    await ended.exited;
    const isGone = {
      [own]: false,
      [[boot, namespace, id, `${started}1`].join(' ')]: true,
      [[boot, namespace, String(ended.pid), started].join(' ')]: true,
      [[crypto.randomUUID(), namespace, id, '1'].join(' ')]: false,
      [[boot, 'pid:[1]', id, '1'].join(' ')]: false,
      [[boot, namespace, '../1', '1'].join(' ')]: false,
      [[boot, namespace, id].join(' ')]: false,
      '': false,
    };
    for (const [owner, expected] of Object.entries(isGone)) {
      expect([owner, await isOwnerGone(owner)]).toEqual([owner, expected]);
    }
  });
});
