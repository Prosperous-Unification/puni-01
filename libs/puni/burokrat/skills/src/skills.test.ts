import { describe, expect, test } from 'bun:test';
import {
  checkoutModule,
  firstStatuses,
  formatRegistry,
  ideaSections,
  recordDirectories,
} from '@puni-monorepo/shared-checkout';
import planSkill from './bundled/puni-plan/SKILL.md' with { type: 'text' };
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
const findings = '.agents/skills/puni-review/SKILL.md';
const assessment = '.agents/skills/puni-build/SKILL.md';
const claudeFindings = '.claude/skills/puni-review/SKILL.md';
const claudeAssessment = '.claude/skills/puni-build/SKILL.md';
const plan = '.agents/skills/puni-plan/SKILL.md';
const claudePlan = '.claude/skills/puni-plan/SKILL.md';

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
  test('installs every skill at the repository root in both discovery directories by default', async () => {
    const repo = open();
    const run = await repo.run();
    expect(run.code).toBe(0);
    expect(run.stderr).toBe('');
    expect(run.stdout).toContain(findings);
    expect(run.stdout).toContain(claudeAssessment);
    expect(repo.get(findings)).toMatch(/^---\nname: puni-review\n/u);
    expect(repo.get(assessment)).toMatch(/^---\nname: puni-build\n/u);
    expect(repo.get(claudeFindings)).toBe(repo.get(findings));
    expect(repo.get(claudeAssessment)).toBe(repo.get(assessment));
    expect(repo.get(plan)).toMatch(/^---\nname: puni-plan\n/u);
    expect(repo.get(claudePlan)).toBe(repo.get(plan));
    expect(repo.get('.agents/skills/puni-workflow/SKILL.md')).toMatch(
      /^---\nname: puni-workflow\n/u,
    );
    expect(repo.get(`sub/${findings}`)).toBeUndefined();
  });

  test.each(['codex', 'gemini', 'copilot', 'cursor'] as const)(
    'installs only in .agents for %s',
    async (platform) => {
      const repo = open();
      expect((await repo.run(platform)).code).toBe(0);
      expect(repo.get(findings)).toBeDefined();
      expect(repo.get(assessment)).toBeDefined();
      expect(repo.get(claudeFindings)).toBeUndefined();
    },
  );

  test('installs only in .claude for Claude Code', async () => {
    const repo = open();
    expect((await repo.run('claude')).code).toBe(0);
    expect(repo.get(claudeFindings)).toBeDefined();
    expect(repo.get(claudeAssessment)).toBeDefined();
    expect(repo.get(findings)).toBeUndefined();
  });

  test('can be rerun and reports that nothing needed to be installed', async () => {
    const repo = open();
    expect((await repo.run()).code).toBe(0);
    const prior = repo.get(findings);
    expect(await repo.run()).toEqual({ code: 0, stdout: 'PUNI skills are current.\n', stderr: '' });
    expect(repo.get(findings)).toBe(prior);
  });

  test('reports an edited skill without partially installing elsewhere', async () => {
    const repo = open({ [`${root}/${claudeAssessment}`]: 'local edit' });
    const run = await repo.run();
    expect(run.code).toBe(1);
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain(claudeAssessment);
    expect(repo.get(claudeAssessment)).toBe('local edit');
    expect(repo.get(findings)).toBeUndefined();
    expect(repo.get(claudeFindings)).toBeUndefined();
  });

  test.each(['.agents', '.agents/skills/puni-review', findings])(
    'refuses to install through a symlink at %s',
    async (path) => {
      const target = { symlink: '/work/other' };
      const repo = open({ [`${root}/${path}`]: target });
      const run = await repo.run();
      expect(run.code).toBe(1);
      expect(run.stderr).toContain(path);
      expect(repo.get(path)).toEqual(target);
      expect(repo.get(claudeFindings)).toBeUndefined();
    },
  );

  test('names a file blocking a destination directory and writes nothing', async () => {
    const repo = open({ [`${root}/.claude/skills`]: 'file' });
    const run = await repo.run();
    expect(run.code).toBe(1);
    expect(run.stderr).toContain('.claude/skills');
    expect(repo.get(findings)).toBeUndefined();
  });

  test('requires a governed system-state repository', async () => {
    const records = open({
      [`${root}/puni.json`]: formatRegistry('system-records', fixtureRemotes, 1),
    });
    expect((await records.run()).stderr).toContain('system-state');
    expect(records.get(findings)).toBeUndefined();
    expect((await open().run(undefined, '/outside')).stderr).toContain('puni.json');
  });
});

describe('[p20] the puni-plan skill on ideas', () => {
  test('names every idea section, the ideas directory and the command that files one', () => {
    for (const section of ideaSections) expect(planSkill).toContain(`\`## ${section}\``);
    expect(planSkill).toContain(`\`${recordDirectories.idea}/${firstStatuses.idea}/\``);
    expect(planSkill).toContain('`puni navigator idea add ');
    expect(planSkill).toContain('`puni navigator idea due`');
    expect(planSkill).toContain('--due DATE --condition TEXT');
  });
});
