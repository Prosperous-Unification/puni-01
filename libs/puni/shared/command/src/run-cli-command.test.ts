import { describe, expect, test } from 'bun:test';
import { defectCall, refuseCall } from '@puni-monorepo/shared-service';
import type { PuniCommandBinding } from './command';
import { puniExitCodes } from './exit-codes';
import { runCliCommand } from './run-cli-command';

/** A credential-shaped sample, built when the test runs so that no file holds one. */
const githubToken = `${['gh', 'p_'].join('')}${'a1B2'.repeat(9)}`;

const binding: PuniCommandBinding<null, null, null> = {
  input: () => null,
  print: () => puniExitCodes.done.code,
};

/** The code and stderr of a command whose call fails with `fail`, its explanation of any other failure quoting a credential. */
async function failing(fail: () => never) {
  const written: string[] = [];
  const io = { cwd: '/', stdout: () => undefined, stderr: (text: string) => written.push(text) };
  const code = await runCliCommand(
    binding,
    () => Promise.resolve(fail()),
    null,
    io,
    () => `the remote said ${githubToken}`,
  );
  return { code, stderr: written.join('') };
}

describe('[p10] [smoke] a command whose call fails', () => {
  test.each([
    ['refused', () => refuseCall(`refused ${githubToken}`), puniExitCodes.refused.code],
    ['defective', () => defectCall(`broken ${githubToken}`), puniExitCodes.failed.code],
    [
      'explained',
      (): never => {
        throw new RangeError('explained by the command');
      },
      puniExitCodes.failed.code,
    ],
  ] as const)('writes a %s line to stderr with no credential', async (_kind, fail, code) => {
    const ended = await failing(fail);

    expect(ended.code).toBe(code);
    expect(ended.stderr).toStartWith('error: ');
    expect(ended.stderr).toContain('[redacted]');
    expect(ended.stderr).not.toContain(githubToken);
  });
});
