import { expect, onTestFinished, test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('../../../../../', import.meta.url).pathname;
const indexPath = new URL('./index.ts', import.meta.url).pathname;
const digest = (byte: string) => `sha256:${byte.repeat(64)}`;

/** A ci.yml of only the integration job, which `services` stands in for. */
function workflowOf(services: string): string {
  return `jobs:
  integration:
    services:
${services}
    env:
      PUNI_TEST_POSTGRES_URL: postgres://postgres@127.0.0.1:5432/postgres
      PUNI_TEST_KEYCLOAK_URL: http://admin:\${{ github.run_id }}@127.0.0.1:8080
`;
}

const postgres = `      postgres:
        image: postgres:17-alpine@${digest('a')}
        env:
          POSTGRES_HOST_AUTH_METHOD: trust
        ports: ['127.0.0.1:5432:5432']
        options: >-
          --health-cmd "pg_isready --username postgres"
          --health-interval 2s
`;
const keycloak = `      keycloak:
        image: keycloak@${digest('b')}
        command: start-dev
        env:
          KC_BOOTSTRAP_ADMIN_PASSWORD: \${{ github.run_id }}
        ports: ['127.0.0.1:8080:8080']
        options: --health-cmd "exec 3<>/dev/tcp/127.0.0.1/9000"
`;

/** A checkout at /checkout that holds only the given files. */
function checkoutOf(texts: Readonly<Record<string, string>>) {
  return {
    exists: (path: string) => path in texts,
    readText: (path: string) => texts[path] ?? '',
  };
}

const workflowPath = '/checkout/.github/workflows/ci.yml';

async function loadLibrary() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  return import('./index');
}

test('[p10] a bundled reader finds the pins from the checkout root', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'puni-pins-'));
  onTestFinished(() => {
    rmSync(scratch, { recursive: true, force: true });
  });
  const entry = `
import { existsSync, readFileSync } from 'node:fs';
import { readPinnedService } from ${JSON.stringify(indexPath)};
const files = { exists: (path) => existsSync(path), readText: (path) => readFileSync(path, 'utf8') };
for (const name of ['postgres', 'keycloak']) {
  console.log(readPinnedService(files, process.argv[2], name, 'generated').image);
}
`;
  await Bun.write(join(scratch, 'entry.ts'), entry);
  const run = async (...args: readonly string[]) => {
    const child = Bun.spawn([process.execPath, ...args], {
      cwd: scratch,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    assert.equal(exitCode, 0, stderr);
    return stdout.trim();
  };
  await run('build', 'entry.ts', '--target', 'bun', '--outdir', 'bundle');
  await Bun.write(join(scratch, 'entry.ts'), 'throw new Error("the bundle ran its source");');
  const images = (await run('bundle/entry.js', root)).split('\n');
  const workflow = await Bun.file(join(root, '.github/workflows/ci.yml')).text();
  expect(images).toHaveLength(2);
  expect(images[0]?.split('/').at(-1)).toStartWith('postgres:');
  expect(images[1]).toContain('keycloak');
  for (const image of images) {
    expect(image).toMatch(/@sha256:[\da-f]{64}$/u);
    expect(workflow).toContain(`image: ${image}\n`);
  }
}, 30_000);

test("[p20] a ci.yml without the integration job's services is refused naming the file", async () => {
  const { PuniPinnedServiceRefused, readPinnedService } = await loadLibrary();
  const refusalOf = (texts: Readonly<Record<string, string>>) => {
    try {
      readPinnedService(checkoutOf(texts), '/checkout', 'postgres', 'generated');
    } catch (cause) {
      expect(cause).toBeInstanceOf(PuniPinnedServiceRefused);
      return cause instanceof Error ? cause.message : '';
    }
    throw new Error('the reader did not refuse');
  };
  expect(refusalOf({})).toBe(
    `${workflowPath} does not say how to start the services of the integration tests: the file is missing`,
  );
  const withoutPostgres = refusalOf({ [workflowPath]: workflowOf(keycloak) });
  expect(withoutPostgres).toStartWith(`${workflowPath} does not say how to start`);
  expect(withoutPostgres).toContain('jobs.integration.services.postgres');
});

test('[p20] reads how CI runs each service, with the secret for its run id', async () => {
  const { readPinnedService } = await loadLibrary();
  const files = checkoutOf({ [workflowPath]: workflowOf(postgres + keycloak) });
  expect(readPinnedService(files, '/checkout/', 'postgres', 'secret')).toEqual({
    image: `postgres:17-alpine@${digest('a')}`,
    options: ['--health-cmd', 'pg_isready --username postgres', '--health-interval', '2s'],
    command: [],
    settings: ['POSTGRES_HOST_AUTH_METHOD=trust'],
    containerPort: '5432',
    url: new URL('postgres://postgres@127.0.0.1:5432/postgres'),
  });
  const read = readPinnedService(files, '/checkout', 'keycloak', 'secret');
  expect(read.command).toEqual(['start-dev']);
  expect(read.options).toEqual(['--health-cmd', 'exec 3<>/dev/tcp/127.0.0.1/9000']);
  expect(read.settings).toEqual(['KC_BOOTSTRAP_ADMIN_PASSWORD=secret']);
  expect(read.url.password).toBe('secret');
});

test('[p20] refuses an image not pinned by its digest, and a file that is not YAML', async () => {
  const { readPinnedService } = await loadLibrary();
  const unpinned = postgres.replace(`@${digest('a')}`, '');
  const refusalOf = (text: string) => () =>
    readPinnedService(checkoutOf({ [workflowPath]: text }), '/checkout', 'postgres', 's');
  assert.throws(refusalOf(workflowOf(unpinned + keycloak)), /an image pinned by its digest/u);
  assert.throws(refusalOf('jobs: ['), (cause: unknown) =>
    String(cause).includes(`${workflowPath} does not say how to start the services`),
  );
});
