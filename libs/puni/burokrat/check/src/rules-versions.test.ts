import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repositoryScope, type PuniUpgradeTexts } from '@puni-monorepo/shared-checkout';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';
import { digestRulesSection, rulesDigestAt } from './agents-rules';
import {
  type PuniTestCheckHost,
  dropRemedies,
  fixtureCheckRules,
  fixtureVersion,
  openCheckHost,
} from './check.test-host';
import type { PuniCheckInput } from './contract';
import {
  appliesAt,
  type PuniCheckRules,
  latestRulesVersionOf,
  type PuniLeveledRule,
  listEveryRule,
  type PuniRepositoryRule,
} from './finding';
import {
  fixtureAgentsRules,
  makeRepositoryPair,
  writeRulesVersionFiles,
} from './repository-pair.test-host';
import {
  checkRules,
  codeRules,
  crossProjectRules,
  latestRulesVersion,
  recordsRules,
  retiredRules,
} from './rule-set.rule';
import { pinAgentsRules } from './rules/entry.rule';

/** A rule that finds `path` wherever it exists, under `id`, from `since` (until `until`). */
function finds(id: string, path: string, since: number, until?: number): PuniRepositoryRule {
  return {
    id,
    since,
    ...(until === undefined ? {} : { until }),
    remedy: `remove ${path}`,
    judge: ({ files }) => (files.exists(path) ? [{ path, message: 'exists' }] : []),
  };
}

/** A rule that finds `path` when the checkout shows it, as a staged or commit view does. */
function shows(id: string, path: string, since: number): PuniRepositoryRule {
  return {
    id,
    since,
    remedy: `remove ${path}`,
    judge: ({ files }) =>
      files.listVisible(repositoryScope).includes(path) ? [{ path, message: 'exists' }] : [],
  };
}

/** The rules section the fixture's `AGENTS.md` must hold from rules version 2. */
const secondRules = '## Rules\n\n1. **The second rules.** Stricter than the first.\n';

/** The last rules version this file walks; production rules from later rules versions are left out. */
const walked = 2;

/** `rules` as rules version {@link walked} left them: none starting later, none stopping later. */
function capRules(rules: readonly PuniRepositoryRule[]): PuniRepositoryRule[] {
  return rules
    .filter((rule) => rule.since <= walked)
    .map((rule) => {
      if (rule.until === undefined || rule.until <= walked) return rule;
      const capped: { -readonly [Key in keyof PuniRepositoryRule]: PuniRepositoryRule[Key] } = {
        ...rule,
      };
      delete capped.until;
      return capped;
    });
}

/** `rules` capped (see {@link capRules}), each keeping its level. */
function capLeveled(rules: readonly PuniLeveledRule[]): PuniLeveledRule[] {
  return rules.flatMap(({ level, rule }) =>
    capRules([rule]).map((capped) => ({ level, rule: capped })),
  );
}

const fixture = fixtureCheckRules({
  1: digestRulesSection(fixtureAgentsRules),
  2: digestRulesSection(secondRules),
});

/**
 * The fixture rules capped at {@link walked}, so the rules versions this file walks are those of the
 * rules it adds, however far the production rules reach.
 */
const base: PuniCheckRules = {
  ...fixture,
  sets: {
    'system-state': capLeveled(fixture.sets['system-state']),
    'system-records': capLeveled(fixture.sets['system-records']),
  },
  crossProject: capRules(fixture.crossProject),
  secrets: {
    'system-state': capRules(fixture.secrets['system-state']),
    'system-records': capRules(fixture.secrets['system-records']),
  },
  changes: { 'system-state': [], 'system-records': [] },
};
const project = (rule: PuniRepositoryRule): PuniLeveledRule => ({ level: 'project', rule });

/**
 * The fixture rules with a later rule in every list, a rules text of rules version 2, and one rule that
 * stops applying at rules version 2.
 */
const laterRules: PuniCheckRules = {
  ...base,
  sets: {
    'system-state': [
      ...base.sets['system-state'],
      project(finds('demo.later', 'later.md', 2)),
      project(finds('demo.also', 'later.md', 2)),
      { level: 'repository', rule: finds('demo.retired', 'retired.md', 1, 2) },
    ],
    'system-records': [
      ...base.sets['system-records'].map(({ level, rule }) => ({ level, rule })),
      { level: 'repository', rule: finds('demo.records', 'AGENTS.md', 2) },
    ],
  },
  crossProject: [...base.crossProject, finds('demo.cross', 'later.md', 2)],
  secrets: {
    'system-state': [...base.secrets['system-state'], shows('demo.staged', 'later.md', 2)],
    'system-records': [...base.secrets['system-records'], shows('demo.secret', 'AGENTS.md', 2)],
  },
};

const scratchDirectories = removeScratchDirectoriesAfterEach();
let state = '';
let records = '';
let host: PuniTestCheckHost;

beforeAll(() => {
  host = openCheckHost(undefined, undefined, laterRules);
});

afterAll(async () => {
  await host.close();
});

beforeEach(() => {
  ({ state, records } = makeRepositoryPair(scratchDirectories));
  writeFileSync(join(state, 'later.md'), 'breaks the later rules\n');
  git(state, 'add', 'later.md');
  git(records, 'add', 'AGENTS.md');
});

/** Runs git in `root` as a fixed author, returning what it printed, trimmed. */
function git(root: string, ...args: string[]): string {
  const child = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd: root,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (child.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${child.stderr.toString()}`);
  return child.stdout.toString().trim();
}

/** Pins the fixture at `rules`; from rules version 2 its `AGENTS.md` holds {@link secondRules}. */
function pin(rules: number): void {
  writeRulesVersionFiles(state, rules);
  if (rules < 2) return;
  const agents = join(state, 'AGENTS.md');
  writeFileSync(agents, readFileSync(agents, 'utf8').replace(fixtureAgentsRules, secondRules));
}

/** The texts of an upgrade giving the fixture's `AGENTS.md` the rules section `section`. */
function withRules(section: string): PuniUpgradeTexts {
  const agents = readFileSync(join(state, 'AGENTS.md'), 'utf8');
  const [head] = agents.split('## Rules');
  return { 'system-state': { 'AGENTS.md': `${head ?? ''}${section}` }, 'system-records': {} };
}

/** The production counts each mode applies at pin 1, before the later rules here. */
/** How many system-state rules apply at the pin `rulesVersion`, of every level or of `level`. */
const cappedCode = capLeveled(codeRules);
const stateAt = (rulesVersion: number) =>
  cappedCode.filter(({ rule }) => appliesAt(rule, rulesVersion)).length;
const projectAt = (rulesVersion: number) =>
  cappedCode.filter(({ level, rule }) => level === 'project' && appliesAt(rule, rulesVersion))
    .length;
const crossCount = capRules(crossProjectRules).length;
const recordsCount = capLeveled(recordsRules).length;
const n = String;

const newer = (ids: string) =>
  `newer: puni.json pins rules version 1; later rules versions add or change: ${ids}; run puni burokrat repo upgrade\n`;
const later = (id: string) => `${id} later.md: exists; fix: remove later.md`;

const modes: readonly (readonly [string, PuniCheckInput, string, string])[] = [
  [
    'whole',
    {},
    `ok: system-state, ${n(stateAt(1) + 1)} rules, no findings.\n${newer('agents.index, agents.rules, demo.also, demo.later, index.leftover, index.purpose, index.words')}`,
    `${later('demo.also')}\n${later('demo.later')}\nfail: system-state, ${n(stateAt(2) + 2)} rules, 2 findings.\n`,
  ],
  [
    '--project one',
    { project: 'one' },
    `ok: system-state, project one, ${n(projectAt(1))} rules, no findings.\n${newer('demo.also, demo.later')}`,
    `${later('demo.also')}\n${later('demo.later')}\nfail: system-state, project one, ${n(projectAt(2) + 2)} rules, 2 findings.\n`,
  ],
  [
    '--cross-project-links',
    { crossProjectLinks: true },
    `ok: system-state, cross-project links, ${crossCount === 1 ? '1 rule' : `${n(crossCount)} rules`}, no findings.\n${newer('demo.cross')}`,
    `${later('demo.cross')}\nfail: system-state, cross-project links, ${n(crossCount + 1)} rules, 1 finding.\n`,
  ],
  [
    '--staged',
    { staged: true },
    `ok: system-state, staged files, 2 rules, no findings.\n${newer('demo.staged')}`,
    `${later('demo.staged')}\nfail: system-state, staged files, 3 rules, 1 finding.\n`,
  ],
  [
    '--repo system-records --staged',
    { repo: 'system-records', staged: true },
    `ok: system-records, staged files, 2 rules, no findings.\n${newer('demo.secret')}`,
    'demo.secret AGENTS.md: exists; fix: remove AGENTS.md\nfail: system-records, staged files, 3 rules, 1 finding.\n',
  ],
  [
    '--repo system-records',
    { repo: 'system-records' },
    `ok: system-records, ${n(recordsCount)} rules, no findings.\n${newer('demo.records')}`,
    `demo.records AGENTS.md: exists; fix: remove AGENTS.md\nfail: system-records, ${n(recordsCount + 1)} rules, 1 finding.\n`,
  ],
];

describe('[p10] check at a rules pin', () => {
  test.each(modes)(
    '%s at pin 1 applies no later rule and names them',
    async (_mode, request, out) => {
      expect(await host.runCheck(request, state)).toEqual({ code: 0, stdout: out, stderr: '' });
    },
  );

  test.each(modes)(
    '%s at pin 2 applies them, with nothing newer',
    async (_mode, request, _ok, out) => {
      pin(2);
      expect(await host.runCheck(request, state)).toEqual({ code: 1, stdout: out, stderr: '' });
    },
  );

  test('--commits at pin 1 applies no later secret rule and names it; at pin 2 it applies', async () => {
    git(state, 'reset', '-q', 'later.md');
    git(state, 'add', '-A');
    git(state, 'reset', '-q', 'later.md');
    git(state, 'commit', '-q', '-m', 'base');
    git(state, 'add', 'later.md');
    git(state, 'commit', '-q', '-m', 'later');
    const hash = git(state, 'rev-parse', '--short', 'HEAD');
    expect(await host.runCheck({ commits: 'HEAD~1..HEAD' }, state)).toEqual({
      code: 0,
      stdout: `ok: system-state, commits HEAD~1..HEAD, 1 commit, 2 rules, no findings.\n${newer('demo.staged')}`,
      stderr: '',
    });
    pin(2);
    expect(await host.runCheck({ commits: 'HEAD~1..HEAD' }, state)).toEqual({
      code: 1,
      stdout: `demo.staged ${hash}:later.md: exists; fix: remove later.md; ${hash} is pushed, so it is public: rotate any credential it exposed, and before merge rewrite the branch so that no commit holds it (\`git rebase -i HEAD~1\`, edit ${hash}, \`git push --force-with-lease\`)\nfail: system-state, commits HEAD~1..HEAD, 1 commit, 3 rules, 1 finding.\n`,
      stderr: '',
    });
  });

  test('a retired rule applies before its until and is neither applied nor newer after', async () => {
    writeFileSync(join(state, 'retired.md'), 'x\n');
    expect((await host.runCheck({}, state)).stdout).toStartWith(
      `demo.retired retired.md: exists; fix: remove retired.md\nfail: system-state, ${n(stateAt(1) + 1)} rules, 1 finding.\n`,
    );
    pin(2);
    expect((await host.runCheck({}, state)).stdout).not.toContain('demo.retired');
  });

  test('at pin 2 the rules text of rules version 1 is an agents.rules finding naming the upgrade', async () => {
    pin(2);
    const agents = join(state, 'AGENTS.md');
    writeFileSync(agents, readFileSync(agents, 'utf8').replace(secondRules, fixtureAgentsRules));
    expect((await host.runCheck({}, state)).stdout).toContain(
      `agents.rules AGENTS.md: rules section digests to ${digestRulesSection(fixtureAgentsRules)}, not ${digestRulesSection(secondRules)}, the rules in force at rules version 2; fix: restore`,
    );
  });

  test.each([{}, { repo: 'system-records' } as const])(
    'a pin past the latest rules version is refused naming both rules versions and the version, exit 2: %j',
    async (request) => {
      pin(3);
      expect(await host.runCheck(request, state)).toEqual({
        code: 2,
        stdout: '',
        stderr: `error: puni.json pins rules version 3, but puni ${fixtureVersion} knows only up to rules version 2; upgrade puni\n`,
      });
    },
  );
});

describe('[p20] the latest rules', () => {
  test('their rules version is the latest since or until of every injected list', () => {
    expect(host.container.resolve('latestRules').rulesVersion).toBe(2);
    expect(latestRulesVersionOf([finds('a.b', 'x', 1, 4)])).toBe(4);
  });

  test('judge every repository at the latest rules version as if each file named held the given text', () => {
    writeRulesVersionFiles(state, 2);
    const judged = host.container.resolve('latestRules').judge(state, withRules(secondRules));
    expect(dropRemedies(judged['system-state'])).toEqual([
      { rule: 'demo.also', path: 'later.md', message: 'exists' },
      { rule: 'demo.later', path: 'later.md', message: 'exists' },
    ]);
    expect(dropRemedies(judged['system-records'])).toEqual([
      { rule: 'demo.records', path: 'AGENTS.md', message: 'exists' },
    ]);
    expect(
      host.container
        .resolve('latestRules')
        .judge(state, withRules(fixtureAgentsRules))
        ['system-state'].map(({ rule }) => rule),
    ).toEqual(['agents.rules', 'demo.also', 'demo.later']);
  });

  test('a records checkout that is not beside the state one is its one finding', () => {
    writeRulesVersionFiles(state, 2);
    rmSync(records, { recursive: true });
    const judged = host.container.resolve('latestRules').judge(state, withRules(secondRules));
    expect(judged['system-records'].map(({ rule, path }) => `${rule} ${path}`)).toEqual([
      'repository.checkout .',
    ]);
    expect(judged['system-state']).toHaveLength(2);
  });

  test('a section holds the rules of a rules version when its digest is the one in force there', () => {
    const latest = host.container.resolve('latestRules');
    expect([
      latest.holdsRulesOf(secondRules, 2),
      latest.holdsRulesOf(fixtureAgentsRules, 2),
      latest.holdsRulesOf(fixtureAgentsRules, 1),
    ]).toEqual([true, false, true]);
  });
});

describe('[p20] agents.rules by rules version', () => {
  const digests = { 1: digestRulesSection(fixtureAgentsRules), 3: digestRulesSection(secondRules) };
  const [first, third] = pinAgentsRules(digests);

  test('is one rule per digest, each applying until the next', () => {
    expect([first?.since, first?.until, third?.since, third?.until]).toEqual([1, 3, 3, undefined]);
    expect(first?.remedy).toEndWith(
      ', then run puni burokrat repo upgrade to take rules version 3',
    );
    expect(latestRulesVersionOf(pinAgentsRules(digests))).toBe(3);
  });

  test('the digest in force is that of the largest rules version at or below the pin', () => {
    expect([0, 1, 2, 3, 9].map((rulesVersion) => rulesDigestAt(digests, rulesVersion))).toEqual([
      undefined,
      digests[1],
      digests[1],
      digests[3],
      digests[3],
    ]);
  });
});

describe('[p10] the production rules', () => {
  test('each id applied at a pin is applied at the next, unless retiredRules retires it there', () => {
    const lists: readonly (readonly PuniRepositoryRule[])[] = [
      ...Object.values(checkRules.sets).map((set) => set.map(({ rule }) => rule)),
      checkRules.crossProject,
      ...Object.values(checkRules.secrets),
    ];
    for (const rules of lists) {
      for (let at = 1; at < latestRulesVersion; at += 1) {
        const ids = (rulesVersion: number) =>
          new Set(rules.filter((rule) => appliesAt(rule, rulesVersion)).map(({ id }) => id));
        const next = ids(at + 1);
        const lost = [...ids(at)].filter((id) => !next.has(id) && retiredRules[id] !== at + 1);
        expect([at, lost]).toEqual([at, []]);
      }
    }
  });

  test('no id applies twice at one pin within a list, but as an until and since pair', () => {
    const lists: readonly (readonly PuniRepositoryRule[])[] = [
      ...Object.values(checkRules.sets).map((set) => set.map(({ rule }) => rule)),
      checkRules.crossProject,
      ...Object.values(checkRules.secrets),
    ];
    for (const rules of lists) {
      for (let at = 1; at <= latestRulesVersion; at += 1) {
        const ids = rules.filter((rule) => appliesAt(rule, at)).map(({ id }) => id);
        const twice = ids.filter((id, index) => ids.indexOf(id) !== index);
        expect([at, twice]).toEqual([at, []]);
      }
    }
  });

  test('every retirement is a rule whose until is its rules version', () => {
    for (const [id, rulesVersion] of Object.entries(retiredRules)) {
      expect(
        listEveryRule(checkRules).some((rule) => rule.id === id && rule.until === rulesVersion),
      ).toBe(true);
    }
  });

  test('the latest rules version is that of every rule', () => {
    expect(latestRulesVersion).toBe(latestRulesVersionOf(listEveryRule(checkRules)));
  });

  test('the TypeScript and Bun rule takes effect at rules version 17', () => {
    const rule = checkRules.sets['system-state'].find(({ rule }) => rule.id === 'code.bun');
    expect(rule?.rule.since).toBe(17);
  });
});
