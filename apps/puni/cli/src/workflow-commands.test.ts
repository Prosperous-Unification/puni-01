import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';
import { type InProcessPuni, openInProcessPuni } from './in-process.test-host';

const scratchDirectories = removeScratchDirectoriesAfterEach();

let puni: InProcessPuni;

beforeAll(() => {
  puni = openInProcessPuni();
});

afterAll(async () => {
  await puni.close();
});

describe('puni workflow in process, over the real composition', () => {
  test('lists the workflows this puni ships, and refuses one it does not', async () => {
    const cwd = scratchDirectories.createDirectory('puni-workflow-');

    const listed = await puni.run(['workflow', 'list', '--json'], cwd);
    const refused = await puni.run(['w', 'run', 'nope', '--state', 'run.json'], cwd);

    expect([listed.code, listed.stderr]).toEqual([0, '']);
    expect(Array.isArray(JSON.parse(listed.stdout))).toBe(true);
    expect(refused).toMatchObject({ code: 2, stdout: '' });
    expect(refused.stderr).toStartWith('error: there is no workflow nope; the workflows: ');
  });
});
