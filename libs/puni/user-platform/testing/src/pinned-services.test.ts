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

const shared = '@puni-monorepo/shared-test-services';

/** The statements of the function `name` in `source`, whose body ends at the first closing line. */
function bodyOf(source: string, name: string): string {
  const start = source.indexOf(`export async function ${name}(`);
  expect([name, start]).not.toEqual([name, -1]);
  const open = source.indexOf('{\n', start) + 2;
  return source.slice(open, source.indexOf('\n}', open)).trim();
}

test('[p20] the pin reader, owner check and variable map have one home', async () => {
  const read = (name: string) => Bun.file(new URL(name, import.meta.url)).text();
  const sources = {
    pinned: await read('./pinned-services.ts'),
    hosts: await read('./local-hosts.ts'),
  };
  for (const [file, source] of Object.entries(sources)) {
    for (const own of [
      'arktype',
      'yaml',
      'ci.yml',
      '/proc',
      'errnoOf',
      'PUNI_TEST_',
      'shared-adapters',
    ]) {
      expect([file, own, source.includes(own)]).toEqual([file, own, false]);
    }
  }
  const imported = /import \{([^}]*)\} from '@puni-monorepo\/shared-test-services';/u.exec(
    sources.pinned,
  );
  for (const [wrapper, home] of [
    ['pinnedServiceOf', 'readPinnedService'],
    ['readOwner', 'readProcessOwner'],
    ['isOwnerGone', 'isProcessOwnerGone'],
  ] as const) {
    expect(imported?.[1]).toContain(home);
    expect(bodyOf(sources.pinned, wrapper)).toMatch(
      new RegExp(`^return ${home}\\([^;]*\\);$`, 'u'),
    );
  }
  expect(sources.pinned).toContain(`export { ownerLabel } from '${shared}';`);
  expect(sources.hosts).toContain(`export { serviceVariables } from '${shared}';`);
});

test("[p20] the testing library's exports are unchanged", async () => {
  /* eslint-disable no-restricted-syntax -- a leaf test fails, not breaks, before its module exists */
  const library = await import('./index');
  const pinned = await import('./pinned-services');
  const hosts = await import('./local-hosts');
  /* eslint-enable no-restricted-syntax -- the imports above are all */
  expect(Object.keys(library).toSorted()).toEqual([
    'addFlow1Fixtures',
    'createScimClient',
    'createTestDnsResolver',
    'describeOnEachDialect',
    'onboardOwner',
    'openTestBrowser',
    'openTestKeycloak',
    'openTestOrigin',
    'openTestStore',
    'readRawRows',
    'refusePublicCalls',
    'runOnEachDialect',
    'runWithoutPublicCalls',
    'sendWithinMachine',
    'stubProviders',
  ]);
  const exported = [...Object.keys(pinned), ...Object.keys(hosts)];
  for (const name of [
    'isOwnerGone',
    'ownerLabel',
    'pinnedServiceOf',
    'readOwner',
    'startUnnamedService',
    'isLocalHost',
    'isLoopbackAddress',
    'isReservedName',
    'serviceVariables',
  ]) {
    expect(exported).toContain(name);
  }
  // In a process of its own: a library imported statically here is never also imported lazily.
  const script = `
const pinned = await import(${JSON.stringify(new URL('./pinned-services.ts', import.meta.url).pathname)});
const hosts = await import(${JSON.stringify(new URL('./local-hosts.ts', import.meta.url).pathname)});
const home = await import('${shared}');
console.log(JSON.stringify([pinned.ownerLabel === home.ownerLabel, hosts.serviceVariables === home.serviceVariables]));
`;
  const child = Bun.spawn([process.execPath, '-e', script], {
    cwd: new URL('..', import.meta.url).pathname,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect([await child.exited, stdout.trim(), stderr]).toEqual([0, '[true,true]', '']);
}, 30_000);
