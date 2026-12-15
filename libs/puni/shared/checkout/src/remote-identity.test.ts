import { describe, expect, test } from 'bun:test';

/**
 * The module, or undefined where it is absent: the before-change proof runs this file on a
 * revision without it, and each case must then fail on its own assertion, not on resolution.
 */
async function remoteIdentityModule() {
  try {
    // eslint-disable-next-line no-restricted-syntax -- The before-change proof runs this test without the new module.
    return await import('./remote-identity');
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ERR_MODULE_NOT_FOUND') return undefined;
    throw error;
  }
}

async function identityOf(url: string) {
  const remoteIdentityOf = (await remoteIdentityModule())?.remoteIdentityOf;
  expect(remoteIdentityOf).toBeFunction();
  return remoteIdentityOf?.(url);
}

describe('[p20] the identity of a remote', () => {
  const login = ['me', 'hush'].join(':');

  test.each([
    'https://github.com/acme/demo-records',
    'https://GitHub.com/Acme/Demo-Records.git/',
    `https://${login}@github.com:443/acme/demo-records`,
    'https://www.github.com/acme/demo-records.git',
    'git@github.com:acme/demo-records.git',
    'github.com:acme/demo-records.git',
    'ssh://git@github.com:22/acme/demo-records',
    'git+ssh://git@github.com/acme/demo-records.git',
    'ssh://git@ssh.github.com:443/acme/demo-records.git',
  ])('%s is the registered repository', async (url) => {
    expect(await identityOf(url)).toBe('github.com/acme/demo-records');
  });

  test.each([
    'https://github.com/fork/demo-records',
    'https://example.invalid/acme/demo-records',
    'https://github.com/acme/demo-records/more',
    'https://github.com:8443/acme/demo-records',
    'ssh://git@github.com:443/acme/demo-records',
    '/acme/demo-records',
    '',
  ])('%s is not', async (url) => {
    expect(await identityOf(url)).not.toBe('github.com/acme/demo-records');
  });
});
