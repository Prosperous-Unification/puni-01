import { parse } from '@optique/core';
import { expect, onTestFinished, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Its offset puts the commit on the 14th where it was made and on the 15th in UTC. */
const committedAt = '2026-12-14T23:30:00-05:00';

/** Where the machine's day differs from UTC's: a day ahead, a day behind, and UTC itself. */
const zones = ['UTC', 'Pacific/Kiritimati', 'Pacific/Pago_Pago'];

/** An empty directory, removed after the test. */
function makeScratchRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'puni-ci-version-'));
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

/** The test host, imported in the test: without the change, the test fails rather than breaks. */
async function openTestHost() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its modules exist
  const host = await import('./version.test-host');
  const ciVersion = host.openCiVersion();
  onTestFinished(() => ciVersion.close());
  return { ...host, ciVersion };
}

test('[p20] puni dash ci version marks a tree with changes', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its modules exist
  const { dashCiParser } = await import('./group');
  expect(parse(dashCiParser, ['version'])).toEqual({
    success: true,
    value: { kind: 'dash ci version' },
  });
  const { ciVersion, commitTree, isReleasableVersion } = await openTestHost();
  const root = makeScratchRoot();
  const id = commitTree(root, committedAt);
  const version = `2026.12.15-${id.slice(0, 8)}`;

  const machineZone = process.env['TZ'];
  onTestFinished(() => {
    if (machineZone === undefined) delete process.env['TZ'];
    else process.env['TZ'] = machineZone;
  });
  for (const zone of zones) {
    process.env['TZ'] = zone;
    expect([zone, await ciVersion.versionAt(root)]).toEqual([
      zone,
      { code: 0, stdout: `${version}\n`, stderr: '' },
    ]);
  }
  expect(isReleasableVersion(version, id)).toBe(true);

  writeFileSync(join(root, 'untracked.txt'), 'b\n');
  const changed = { code: 0, stdout: `${version}-dirty\n`, stderr: '' };
  expect(await ciVersion.versionAt(root)).toEqual(changed);
  rmSync(join(root, 'untracked.txt'));
  writeFileSync(join(root, 'a.txt'), 'changed\n');
  expect(await ciVersion.versionAt(root)).toEqual(changed);
  expect(isReleasableVersion(`${version}-dirty`, id)).toBe(false);
});

test('[p20] puni dash ci version of a tree with no commit is a defect that says so', async () => {
  const { ciVersion, initTree } = await openTestHost();
  const root = makeScratchRoot();
  initTree(root);
  const run = await ciVersion.versionAt(root);
  expect([run.code, run.stdout]).toEqual([1, '']);
  expect(run.stderr).toStartWith(`error: git could not read the commit checked out at ${root}: `);
});

// Hosted qualification range fixture.
