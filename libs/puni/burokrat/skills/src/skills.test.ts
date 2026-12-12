import { describe, expect, test } from 'bun:test';
import {
  checkoutModule,
  firstStatuses,
  formatRegistry,
  ideaSections,
  recordDirectories,
} from '@puni-monorepo/shared-checkout';
import routerSkill from './bundled/puni/SKILL.md' with { type: 'text' };
import {
  closeAfterEach,
  runTestCliCommand,
  fixtureRemotes,
  type PuniMemoryTree,
  createMemoryHost,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import type { PuniSkillsInstallRequest } from './contract';
import { skillsCommandBindings } from './group';
import { burokratSkillsModule } from './module';

const track = closeAfterEach();
const root = '/work/demo';
const router = '.agents/skills/puni/SKILL.md';
const claudeRouter = '.claude/skills/puni/SKILL.md';
const legacy = '.agents/skills/puni-plan';
const shippedRouterFixture = Bun.file(new URL('./fixtures/shipped-router.txt', import.meta.url));
// The build runs changed test files against the old source before it applies the fixture.
const shippedRouter = (await shippedRouterFixture.exists())
  ? await shippedRouterFixture.text()
  : routerSkill;

function open(tree: PuniMemoryTree = {}) {
  const host = createMemoryHost({
    [`${root}/puni.json`]: formatRegistry('system-state', fixtureRemotes, 1),
    ...tree,
  });
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([checkoutModule, burokratSkillsModule])
      .withServices(host.services)
      .buildContainer(),
  );
  return {
    run(platform?: PuniSkillsInstallRequest['platform'], cwd = `${root}/sub`) {
      return runTestCliCommand(
        { commands: skillsCommandBindings, services: container.resolve('burokratSkillsServices') },
        'burokrat skills install',
        { kind: 'burokrat skills install', platform },
        cwd,
      );
    },
    get(path: string) {
      return host.nodes.get(`${root}/${path}`);
    },
  };
}

describe('[p20] skills install', () => {
  test('installs the router at the repository root in both discovery directories by default', async () => {
    const repo = open();
    expect(await repo.run()).toEqual({
      code: 0,
      stdout: `installed: ${router}\ninstalled: ${claudeRouter}\n`,
      stderr: '',
    });
    expect(repo.get(router)).toBe(routerSkill);
    expect(repo.get(claudeRouter)).toBe(routerSkill);
    expect(repo.get(`sub/${router}`)).toBeUndefined();
  });

  test('identifies older skills and preserves local edits on repeated installation', async () => {
    const file = `${legacy}/SKILL.md`;
    const repo = open({ [`${root}/${file}`]: 'local edit' });
    for (const firstLine of [`installed: ${router}`, 'PUNI skills are current.']) {
      expect(await repo.run('codex')).toEqual({
        code: 0,
        stdout: `${firstLine}\nretired skill kept: ${legacy}\n`,
        stderr: '',
      });
      expect(repo.get(file)).toBe('local edit');
    }
  });

  test('updates a shipped router, creates its missing peer and leaves both current on retry', async () => {
    const repo = open({ [`${root}/${router}`]: shippedRouter });
    expect(await repo.run()).toEqual({
      code: 0,
      stdout: `installed: ${claudeRouter}\nupdated: ${router}\n`,
      stderr: '',
    });
    expect(repo.get(router)).toBe(routerSkill);
    expect(repo.get(claudeRouter)).toBe(routerSkill);
    expect((await repo.run()).stdout).toBe('PUNI skills are current.\n');
  });

  test('an edit to a shipped copy preserves both destinations and explains how to keep the edit', async () => {
    const edited = shippedRouter.trimEnd();
    const repo = open({
      [`${root}/${router}`]: shippedRouter,
      [`${root}/${claudeRouter}`]: edited,
    });
    const run = await repo.run();
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(claudeRouter);
    expect(run.stderr).toContain('Move it aside, rerun puni burokrat skills install');
    expect(repo.get(claudeRouter)).toBe(edited);
    expect(repo.get(router)).toBe(shippedRouter);
  });

  test.each(['codex', 'gemini', 'copilot', 'cursor'] as const)(
    'installs only in .agents for %s',
    async (platform) => {
      const repo = open();
      expect((await repo.run(platform)).code).toBe(0);
      expect(repo.get(router)).toBeDefined();
      expect(repo.get(claudeRouter)).toBeUndefined();
    },
  );

  test('installs only in .claude for Claude Code', async () => {
    const repo = open();
    expect((await repo.run('claude')).code).toBe(0);
    expect(repo.get(claudeRouter)).toBeDefined();
    expect(repo.get(router)).toBeUndefined();
  });

  test('can be rerun and reports that nothing needed to be installed', async () => {
    const repo = open();
    expect((await repo.run()).code).toBe(0);
    const prior = repo.get(router);
    expect(await repo.run()).toEqual({ code: 0, stdout: 'PUNI skills are current.\n', stderr: '' });
    expect(repo.get(router)).toBe(prior);
  });

  test('reports an edited skill without partially installing elsewhere', async () => {
    const repo = open({ [`${root}/${claudeRouter}`]: 'local edit' });
    const run = await repo.run();
    expect(run.code).toBe(1);
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain(claudeRouter);
    expect(repo.get(claudeRouter)).toBe('local edit');
    expect(repo.get(router)).toBeUndefined();
  });

  test.each(['.agents', '.agents/skills/puni', router])(
    'refuses to install through a symlink at %s',
    async (path) => {
      const target = { symlink: '/work/other' };
      const repo = open({ [`${root}/${path}`]: target });
      const run = await repo.run();
      expect(run.code).toBe(1);
      expect(run.stderr).toContain(path);
      expect(repo.get(path)).toEqual(target);
      expect(repo.get(claudeRouter)).toBeUndefined();
    },
  );

  test('names a file blocking a destination directory and writes nothing', async () => {
    const repo = open({ [`${root}/.claude/skills`]: 'file' });
    const run = await repo.run();
    expect(run.code).toBe(1);
    expect(run.stderr).toContain('.claude/skills');
    expect(repo.get(router)).toBeUndefined();
  });

  test('requires a governed system-state repository', async () => {
    const records = open({
      [`${root}/puni.json`]: formatRegistry('system-records', fixtureRemotes, 1),
    });
    expect((await records.run()).stderr).toContain('system-state');
    expect(records.get(router)).toBeUndefined();
    expect((await open().run(undefined, '/outside')).stderr).toContain('puni.json');
  });
});

describe('[p20] the installed router through delivery', () => {
  async function installedInstructions() {
    const repo = open();
    expect((await repo.run('codex')).code).toBe(0);
    const contents = repo.get(router);
    if (typeof contents !== 'string') throw new Error(`Missing installed router at ${router}`);
    return contents.replace(/\s+/gu, ' ');
  }

  test('routes a plain plan through publication and requires tested, merged, published builds', async () => {
    const instructions = await installedInstructions();
    for (const phrase of [
      '"create a plan for ..." runs `plan`',
      "Report the published plan's records-relative path",
      "Each leaf's tests pass",
      'Every delivery PR is merged',
      'the whole gate passes on the reviewed target revision',
      "build report and completed plan are committed on the records remote's default branch",
    ])
      expect(instructions).toContain(phrase);
  });

  test('keeps state and journals in ignored records storage and honors explicit read-only routes', async () => {
    const instructions = await installedInstructions();
    for (const phrase of [
      'dash/runs/<UTC date>-<workflow>-<UUID>/state.sqlite',
      'journal=<absolute run directory>/leaves',
      'journal=<absolute run directory>/review.json',
      'Retry publication in the same run',
      'publish the checked review or stress record and report its path',
      'feedback-only request, set `save=off`',
      'use `puni dash ops node converge NODE` and return the preview',
      "Report the verified apply's receipt path after publication",
    ])
      expect(instructions).toContain(phrase);
  });

  test('finishes an older journal with its originating CLI and publishes the checked result once', async () => {
    const instructions = await installedInstructions();
    for (const phrase of [
      'source revision that created the run',
      'Confirm the earlier CLI accepts the definition with `puni workflow status --state STATE`',
      'same absolute state path',
      'Require the successful converge check before filing an apply receipt',
      "Check the records remote for that run's record first",
      'File, check and publish the existing result',
      'Never start a fresh review or replay an apply',
    ])
      expect(instructions).toContain(phrase);
  });
});

describe('[p20] the puni router on ideas', () => {
  test('names every idea section, the ideas directory and the command that files one', () => {
    for (const section of ideaSections) expect(routerSkill).toContain(`\`## ${section}\``);
    expect(routerSkill).toContain(`\`${recordDirectories.idea}/${firstStatuses.idea}/\``);
    expect(routerSkill).toContain('`puni navigator idea add ');
    expect(routerSkill).toContain('`puni navigator idea due`');
    expect(routerSkill).toContain('--due DATE --condition TEXT');
  });
});

describe('[p20] the puni router on a request to build something', () => {
  test('triggers on a build request and chains plan, build and review', () => {
    const description = /^description: (?<text>.+)$/mu.exec(routerSkill)?.groups?.['text'] ?? '';
    for (const verb of ['build', 'implement', 'ship']) expect(description).toContain(verb);
    for (const step of ['Plan', 'Build', 'Review', 'Deliver']) {
      expect(routerSkill).toContain(`**${step}.**`);
    }
  });

  test('counts the build done only once merged and deployed, or its production image built', () => {
    expect(routerSkill).toContain('merged into `main`');
    expect(routerSkill).toContain(
      'An open PR, a pushed branch or a passing local gate is not done.',
    );
    expect(routerSkill).toContain('only in a local checkout or worktree is not delivered');
    expect(routerSkill).toContain('production image is built from `main`');
  });

  test('builds away from keyboard by default and plans with the user only when asked', () => {
    expect(routerSkill).toContain('`settings-preset=nav/settings/plan/afk.json`');
    expect(routerSkill).toContain('`settings-preset=nav/settings/plan/interactive.json`');
    for (const bar of ['autonomy.accept.ownerAt', 'autonomy.accept.agentFrom', 'stress.ownerAt']) {
      expect(routerSkill).toContain(`\`${bar}\``);
    }
    expect(routerSkill).toContain('Track confidence at every step');
  });
});
