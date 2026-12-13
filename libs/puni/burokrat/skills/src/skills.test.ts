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
import { codexRouteTrustHash, routeCommand, routeDirective, withRouteHook } from './prompt-route';

const track = closeAfterEach();
const root = '/work/demo';
const router = '.agents/skills/puni/SKILL.md';
const claudeRouter = '.claude/skills/puni/SKILL.md';
const legacy = '.agents/skills/puni-plan';
const codexHome = '/home/someone/.codex';
const claudeSettings = '.claude/settings.json';
const hookLines = {
  claude: `installed: ${claudeSettings}\n`,
  codex: `installed: ${codexHome}/hooks.json\ninstalled: ${codexHome}/config.toml\n`,
};
const shippedRouterFixture = Bun.file(new URL('./fixtures/shipped-router.txt', import.meta.url));
// The build runs changed test files against the old source before it applies the fixture.
const shippedRouter = (await shippedRouterFixture.exists())
  ? await shippedRouterFixture.text()
  : routerSkill;

function open(
  tree: PuniMemoryTree = {},
  ambient: Readonly<Record<string, string>> = { CODEX_HOME: codexHome },
) {
  const host = createMemoryHost({
    [`${root}/puni.json`]: formatRegistry('system-state', fixtureRemotes, 1),
    ...tree,
  });
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([checkoutModule, burokratSkillsModule])
      .withServices(host.services)
      .withServices({
        ambientEnvironment: () => ({ variables: () => ambient }),
      })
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
    route(cwd = `${root}/sub`) {
      return runTestCliCommand(
        { commands: skillsCommandBindings, services: container.resolve('burokratSkillsServices') },
        'burokrat skills route',
        { kind: 'burokrat skills route' },
        cwd,
      );
    },
    get(path: string) {
      return host.nodes.get(path.startsWith('/') ? path : `${root}/${path}`);
    },
  };
}

describe('[p20] skills install', () => {
  test('installs the router at the repository root in both discovery directories by default', async () => {
    const repo = open();
    expect(await repo.run()).toEqual({
      code: 0,
      stdout: `installed: ${router}\ninstalled: ${claudeRouter}\n${hookLines.claude}${hookLines.codex}`,
      stderr: '',
    });
    expect(repo.get(router)).toBe(routerSkill);
    expect(repo.get(claudeRouter)).toBe(routerSkill);
    expect(repo.get(`sub/${router}`)).toBeUndefined();
  });

  test('identifies older skills and preserves local edits on repeated installation', async () => {
    const file = `${legacy}/SKILL.md`;
    const repo = open({ [`${root}/${file}`]: 'local edit' });
    for (const firstLines of [
      `installed: ${router}\n${hookLines.codex}`,
      'PUNI skills are current.\n',
    ]) {
      expect(await repo.run('codex')).toEqual({
        code: 0,
        stdout: `${firstLines}retired skill kept: ${legacy}\n`,
        stderr: '',
      });
      expect(repo.get(file)).toBe('local edit');
    }
  });

  test('updates a shipped router, creates its missing peer and leaves both current on retry', async () => {
    const repo = open({ [`${root}/${router}`]: shippedRouter });
    expect(await repo.run()).toEqual({
      code: 0,
      stdout: `installed: ${claudeRouter}\n${hookLines.claude}${hookLines.codex}updated: ${router}\n`,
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

describe('[p20] the prompt route hook', () => {
  const routeGroup = {
    hooks: [{ type: 'command', command: `${routeCommand} || exit 1`, timeout: 30 }],
  };
  const sessionStart = { SessionStart: [{ hooks: [{ type: 'command', command: 'state.sh' }] }] };
  const trustHeader = `[hooks.state."${codexHome}/hooks.json:user_prompt_submit:1:0"]`;

  function json(value: unknown) {
    if (typeof value !== 'string') throw new Error('expected a file');
    return JSON.parse(value) as unknown;
  }

  test('Claude Code gets the hook and no bundled skills in the committed settings, keeping its other keys', async () => {
    const repo = open({ [`${root}/${claudeSettings}`]: '{"model":"opus","hooks":{"Stop":[]}}' });
    expect((await repo.run('claude')).stdout).toContain(`updated: ${claudeSettings}`);
    expect(json(repo.get(claudeSettings))).toEqual({
      model: 'opus',
      hooks: { Stop: [], UserPromptSubmit: [routeGroup] },
      disableBundledSkills: true,
    });
    expect(repo.get(`${codexHome}/hooks.json`)).toBeUndefined();
    expect((await repo.run('claude')).stdout).toBe('PUNI skills are current.\n');
  });

  test("Codex gets the hook in the user's home with the trust Codex asks of it", async () => {
    const repo = open({
      [`${codexHome}/hooks.json`]: JSON.stringify({
        hooks: {
          ...sessionStart,
          UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'x' }] }],
        },
      }),
      [`${codexHome}/config.toml`]: 'model = "m"',
    });
    expect((await repo.run('codex')).code).toBe(0);
    expect(json(repo.get(`${codexHome}/hooks.json`))).toEqual({
      hooks: {
        ...sessionStart,
        UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'x' }] }, routeGroup],
      },
    });
    expect(repo.get(`${codexHome}/config.toml`)).toBe(
      `model = "m"\n\n${trustHeader}\ntrusted_hash = "${codexRouteTrustHash}"\nenabled = true\n`,
    );
    expect(repo.get(claudeSettings)).toBeUndefined();
    expect((await repo.run('codex')).stdout).toBe('PUNI skills are current.\n');
  });

  test('the trust hash is the one Codex 0.177.3 computes for the route hook', () => {
    expect(codexRouteTrustHash).toBe(
      'sha256:115b6c881cae1604a714c43d7485232910ef3b45e79ed8948de528d756342d6f',
    );
  });

  test('refuses to replace trust Codex holds for another version of the hook, and writes nothing', async () => {
    const stale = `[hooks.state."${codexHome}/hooks.json:user_prompt_submit:0:0"]\ntrusted_hash = "sha256:old"\n`;
    const repo = open({ [`${codexHome}/config.toml`]: stale });
    const run = await repo.run('codex');
    expect(run.code).toBe(1);
    expect(run.stderr).toContain('trusts another version');
    expect(repo.get(`${codexHome}/hooks.json`)).toBeUndefined();
    expect(repo.get(router)).toBeUndefined();
    expect(repo.get(`${codexHome}/config.toml`)).toBe(stale);
  });

  test('names settings that are not JSON instead of overwriting them', async () => {
    const repo = open({ [`${root}/${claudeSettings}`]: '{' });
    const run = await repo.run('claude');
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(`${claudeSettings} is not valid JSON`);
    expect(repo.get(claudeSettings)).toBe('{');
  });

  test.each(['gemini', 'copilot', 'cursor'] as const)(
    '%s has no hook to install',
    async (platform) => {
      const repo = open();
      expect((await repo.run(platform)).stdout).toBe(`installed: ${router}\n`);
    },
  );

  test('tells a session in a checkout with the router to load it first, naming each installed copy', async () => {
    const repo = open();
    await repo.run();
    const run = await repo.route();
    expect(run.code).toBe(0);
    expect(run.stdout).toBe(
      `${routeDirective([`${root}/${router}`, `${root}/${claudeRouter}`])}\n`,
    );
    expect(run.stdout).toContain(
      'A reply within a running workflow, or a ticket of one, is no new request.',
    );
  });

  test('locates the checkout from CLAUDE_PROJECT_DIR when Claude Code sets it', async () => {
    const repo = open({}, { CODEX_HOME: codexHome, CLAUDE_PROJECT_DIR: root });
    await repo.run();
    expect((await repo.route('/outside')).stdout).toContain('load the `puni` skill');
  });

  test('says nothing in a records repository, where the router cannot be installed', async () => {
    const repo = open({
      [`${root}/puni.json`]: formatRegistry('system-records', fixtureRemotes, 1),
    });
    expect(await repo.route()).toEqual({ code: 0, stdout: '', stderr: '' });
  });

  test('says nothing outside a PUNI checkout, and asks for the install where the router is missing', async () => {
    const repo = open();
    expect(await repo.route('/outside')).toEqual({ code: 0, stdout: '', stderr: '' });
    const missing = await repo.route();
    expect(missing.code).toBe(0);
    expect(missing.stdout).toContain('run `puni burokrat skills install`');
  });

  test('replaces an earlier route hook in place, even one sharing a group, and drops further copies', async () => {
    const other = { type: 'command', command: 'x' };
    const repo = open({
      [`${root}/${claudeSettings}`]: JSON.stringify({
        hooks: {
          UserPromptSubmit: [
            { hooks: [other, { type: 'command', command: routeCommand }] },
            { hooks: [{ type: 'command', command: routeCommand }] },
          ],
        },
      }),
    });
    expect((await repo.run('claude')).code).toBe(0);
    expect(json(repo.get(claudeSettings))).toEqual({
      hooks: { UserPromptSubmit: [{ hooks: [other, routeGroup.hooks[0]] }] },
      disableBundledSkills: true,
    });
  });

  test('reads the empty hooks.json a confined Codex round leaves as no hooks', async () => {
    const repo = open({ [`${codexHome}/hooks.json`]: '' });
    expect((await repo.run('codex')).code).toBe(0);
    expect(json(repo.get(`${codexHome}/hooks.json`))).toEqual({
      hooks: { UserPromptSubmit: [routeGroup] },
    });
  });

  test('keys the trust by the real path of a linked CODEX_HOME, as Codex does', async () => {
    const real = '/data/codex';
    const repo = open({ [codexHome]: { symlink: real }, [`${real}/config.toml`]: '' });
    expect((await repo.run('codex')).code).toBe(0);
    expect(repo.get(`${real}/config.toml`)).toContain(
      `[hooks.state."${real}/hooks.json:user_prompt_submit:0:0"]`,
    );
  });

  test('keys the trust by the real path when a link target lies under another link', async () => {
    const repo = open({
      [codexHome]: { symlink: '/mnt/link/codex' },
      '/mnt/link': { symlink: '/data' },
      '/data/codex/config.toml': '',
    });
    expect((await repo.run('codex')).code).toBe(0);
    expect(repo.get('/data/codex/config.toml')).toContain(
      '[hooks.state."/data/codex/hooks.json:user_prompt_submit:0:0"]',
    );
  });

  test('writes a linked hooks.json through its link', async () => {
    const link = { symlink: '/dotfiles/codex/hooks.json' };
    const repo = open({
      [`${codexHome}/hooks.json`]: link,
      '/dotfiles/codex/hooks.json': '{"hooks":{"SessionStart":[]}}',
    });
    expect((await repo.run('codex')).code).toBe(0);
    expect(repo.get(`${codexHome}/hooks.json`)).toEqual(link);
    expect(json(repo.get('/dotfiles/codex/hooks.json'))).toEqual({
      hooks: { SessionStart: [], UserPromptSubmit: [routeGroup] },
    });
  });

  test('reads trust in any TOML form, and refuses one that disables the hook', async () => {
    const key = `${codexHome}/hooks.json:user_prompt_submit:0:0`;
    const disabled = `[hooks.state."${key}"]\ntrusted_hash = "${codexRouteTrustHash}"\nenabled=false # off\n`;
    expect((await open({ [`${codexHome}/config.toml`]: disabled }).run('codex')).stderr).toContain(
      'disables the',
    );
    const inline = `[hooks.state]\n"${key}" = { trusted_hash = "${codexRouteTrustHash}" }\n`;
    const repo = open({ [`${codexHome}/config.toml`]: inline });
    expect((await repo.run('codex')).code).toBe(0);
    expect(repo.get(`${codexHome}/config.toml`)).toBe(inline);
  });

  test('refuses to append trust that would leave config.toml invalid TOML', async () => {
    const config =
      '[hooks]\nstate = { "/other/hooks.json:pre_tool_use:0:0" = { enabled = false } }\n';
    const repo = open({ [`${codexHome}/config.toml`]: config });
    const run = await repo.run('codex');
    expect(run.stderr).toContain('cannot take a [hooks.state] table');
    expect(repo.get(`${codexHome}/config.toml`)).toBe(config);
  });

  test('keeps the trust keys of hooks around an earlier route hook', async () => {
    const mine = { hooks: [{ type: 'command', command: 'mine.sh' }] };
    const trust = (group: number, hash: string) =>
      `[hooks.state."${codexHome}/hooks.json:user_prompt_submit:${String(group)}:0"]\ntrusted_hash = "${hash}"\n`;
    const repo = open({
      [`${codexHome}/hooks.json`]: JSON.stringify({
        hooks: {
          UserPromptSubmit: [{ hooks: [{ type: 'command', command: routeCommand }] }, mine],
        },
      }),
      [`${codexHome}/config.toml`]: `${trust(0, 'sha256:earlier')}\n${trust(1, 'sha256:mine')}`,
    });
    const run = await repo.run('codex');
    expect(run.stderr).toContain('user_prompt_submit:0:0');
    expect(json(repo.get(`${codexHome}/hooks.json`))).toEqual({
      hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: routeCommand }] }, mine] },
    });
  });

  test('refuses a Codex hooks.json listing the route hook twice, since dropping one moves trust keys', async () => {
    const route = { type: 'command', command: routeCommand };
    const mine = { hooks: [{ type: 'command', command: 'mine.sh' }] };
    const hooks = JSON.stringify({
      hooks: { UserPromptSubmit: [{ hooks: [route] }, { hooks: [route] }, mine] },
    });
    const repo = open({ [`${codexHome}/hooks.json`]: hooks });
    expect((await repo.run('codex')).stderr).toContain('listed 2 times');
    expect(repo.get(`${codexHome}/hooks.json`)).toBe(hooks);
  });

  test('refuses a relative CODEX_HOME, and one that loops through links, writing nothing', async () => {
    const relative = open({}, { CODEX_HOME: 'codex' });
    expect((await relative.run('codex')).stderr).toContain('is not an absolute path');
    const looping = open({ [codexHome]: { symlink: codexHome } });
    expect((await looping.run('codex')).stderr).toContain('loops through links');
    expect(looping.get(`${codexHome}/hooks.json`)).toBeUndefined();
  });

  test('the committed .claude/settings.json is what skills install writes', async () => {
    const committed: unknown = await Bun.file(
      new URL('../../../../../.claude/settings.json', import.meta.url),
    ).json();
    const routed = withRouteHook(committed);
    expect('invalid' in routed ? routed.invalid : routed.changed).toBe(false);
    expect(committed).toMatchObject({ disableBundledSkills: true });
  });

  test('without CODEX_HOME, the hook goes in .codex under the home directory', async () => {
    const repo = open({}, {});
    const run = await repo.run('codex');
    expect(run.code).toBe(0);
    const home = /installed: (\/\S+)\/hooks\.json/u.exec(run.stdout)?.[1];
    expect(home).toEndWith('/.codex');
    expect(json(repo.get(`${String(home)}/hooks.json`))).toEqual({
      hooks: { UserPromptSubmit: [routeGroup] },
    });
  });
});
