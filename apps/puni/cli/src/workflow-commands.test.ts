import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { removeScratchDirectoriesAfterEach, runGit } from '@puni-monorepo/shared-testing';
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

  test('init-repo runs to done: the pair created, the skills installed, the check passing', async () => {
    const parent = scratchDirectories.createDirectory('puni-init-repo-');
    const state = join(parent, 'shop');
    mkdirSync(state);
    runGit(parent, ['init', '-q', '-b', 'main', state]);

    const run = await puni.run(
      [
        'workflow',
        'run',
        'init-repo',
        '--state',
        '../init.json',
        '--input',
        'name=shop',
        '--input',
        'owner=acme',
      ],
      state,
    );

    expect([run.code, run.stderr]).toEqual([0, '']);
    expect(JSON.parse(run.stdout)).toEqual({
      status: 'done',
      outputs: {
        init: {
          state: 'https://github.com/acme/shop',
          records: 'https://github.com/acme/shop-records',
        },
        skills: {
          installed: expect.arrayContaining(['.claude/skills/puni-findings/SKILL.md']) as unknown,
        },
        check: { summary: expect.stringMatching(/^system-state, \d+ rules$/u) as unknown },
      },
    });
    expect(existsSync(join(parent, 'shop-records', 'AGENTS.md'))).toBe(true);
    expect(existsSync(join(parent, 'init.json'))).toBe(true);
  });

  test('init-repo answers failed, naming the summary, when the check finds something', async () => {
    const parent = scratchDirectories.createDirectory('puni-init-repo-');
    const state = join(parent, 'shop');
    mkdirSync(state);

    const run = await puni.run(
      [
        'workflow',
        'run',
        'init-repo',
        '--state',
        '../init.json',
        '--input',
        'name=shop',
        '--input',
        'owner=acme',
      ],
      state,
    );

    expect(run.code).toBe(1);
    expect(JSON.parse(run.stdout)).toMatchObject({ status: 'failed', task: 'check', attempt: 1 });
    expect((JSON.parse(run.stdout) as { reason: string }).reason).toStartWith('the check failed: ');
  });
});
