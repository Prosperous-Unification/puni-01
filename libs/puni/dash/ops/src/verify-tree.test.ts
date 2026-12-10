import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { scenarioArguments } from './infra-test-scenarios';
import { aloneBecause, breakBatches, rolesOfCases, targetsOf } from './infra-test-breaks';
import { nodeTypes } from './nodes';
import { filledTestVars, testVarsFixtures, testVarsPath } from './test-vars';
import { joinCaseFiles } from './case-files';
import { caseFilePath, readCaseFile, type PuniCaseScope } from './verify-cases';
import { playbookRoles, verifyPlayProblem } from './verify-inputs';
import { baselinePath, readBaseline, verifyTasks } from './verify-report';

/** The tree verify reads: `infra/ansible`. */
const ansible = join(import.meta.dir, '..', '..', '..', '..', '..', 'infra', 'ansible');
const read = (path: string) => readFileSync(join(ansible, path), 'utf8');
const scopes: readonly PuniCaseScope[] = ['common', ...nodeTypes];
const caseFile = (scope: PuniCaseScope) =>
  readCaseFile(caseFilePath(scope), read(caseFilePath(scope)), scope);

describe('[p10] the case files of infra/ansible', () => {
  test.each(scopes)('%s has a case file that reads', (scope) => {
    expect(existsSync(join(ansible, caseFilePath(scope)))).toBe(true);
    expect(caseFile(scope).cases.length).toBeGreaterThan(0);
  });

  test.each(nodeTypes)(
    'every case of a %s node names its plan leaf, and no id is shared',
    (type) => {
      const joined = joinCaseFiles(caseFile('common'), caseFile(type));
      for (const one of joined.cases)
        expect({ id: one.id, leaf: one.leaf.length > 0 }).toEqual({ id: one.id, leaf: true });
      expect(new Set(joined.cases.map((one) => one.id)).size).toBe(joined.cases.length);
    },
  );

  test.each(nodeTypes)("%s's playbook runs the roles the common file speaks for", (type) => {
    const roles = playbookRoles(read(`playbooks/${type}.yml`));
    for (const role of ['guard', 'base', 'otel_collector']) expect(roles).toContain(role);
  });

  test.each(nodeTypes)(
    "the roles %s's case files name are the roles its playbook runs, every one",
    (type) => {
      const joined = joinCaseFiles(caseFile('common'), caseFile(type));
      const roles = playbookRoles(read(`playbooks/${type}.yml`));
      expect(Object.keys(joined.roles).sort()).toEqual([...roles].sort());
    },
  );

  test.each(nodeTypes)(
    "%s's breaks that share a batch share no target, and none of them says break_alone",
    (type) => {
      const joined = joinCaseFiles(caseFile('common'), caseFile(type));
      for (const batch of breakBatches(joined.cases)) {
        if (batch.length === 1) continue;
        for (const [index, one] of batch.entries()) {
          expect({ id: one.id, alone: aloneBecause(one) }).toEqual({
            id: one.id,
            alone: undefined,
          });
          for (const other of batch.slice(index + 1)) {
            const shared = [...targetsOf(one)].filter((target) => targetsOf(other).has(target));
            expect({ pair: [one.id, other.id], shared }).toEqual({
              pair: [one.id, other.id],
              shared: [],
            });
          }
        }
      }
    },
  );

  test.each(scopes)('every break of %s that runs nft names the table it touches', (scope) => {
    for (const one of caseFile(scope).cases) {
      if (one.break === undefined || !/(?:^|[\s;&|(])nft\s/u.test(one.break)) continue;
      const tables = [...targetsOf(one)].filter((target) => target.startsWith('nft:'));
      expect({ id: one.id, some: tables.length > 0 }).toEqual({ id: one.id, some: true });
    }
  });

  test.each(scopes)(
    "every role %s's case file names is a role under infra/ansible/roles",
    (scope) => {
      const roles = readdirSync(join(ansible, 'roles'));
      for (const role of Object.keys(caseFile(scope).roles)) {
        expect({ role, exists: roles.includes(role) }).toEqual({ role, exists: true });
      }
    },
  );

  test.each(nodeTypes)('every case of %s has a role whose apply repairs it', (type) => {
    const joined = joinCaseFiles(caseFile('common'), caseFile(type));
    for (const one of joined.cases) {
      expect({ id: one.id, some: rolesOfCases([one], joined.roles).length > 0 }).toEqual({
        id: one.id,
        some: true,
      });
    }
  });

  test("the common file's roles are run by every playbook", () => {
    for (const type of nodeTypes) {
      const roles = playbookRoles(read(`playbooks/${type}.yml`));
      for (const role of Object.keys(caseFile('common').roles)) {
        expect({ type, role, run: roles.includes(role) }).toEqual({ type, role, run: true });
      }
    }
  });

  test.each(scopes)("%s's scenarios are scripts that exist and run", (scope) => {
    for (const { path } of caseFile(scope).scenarios) {
      expect({ path, exists: existsSync(join(ansible, path)) }).toEqual({ path, exists: true });
      expect({ path, mode: statSync(join(ansible, path)).mode & 0o111 }).toEqual({
        path,
        mode: 0o111,
      });
    }
  });
});

describe('[p10] the tests of infra/ansible are paired with what they test', () => {
  const playbooks = readdirSync(join(ansible, 'playbooks')).filter((file) => file.endsWith('.yml'));

  test('every playbook is a node type with a case file and test vars, so each type can be stamped', () => {
    for (const playbook of playbooks) {
      const type = nodeTypes.find((known) => `${known}.yml` === playbook);
      expect({ playbook, type: type !== undefined }).toEqual({ playbook, type: true });
      if (type === undefined) continue;
      for (const path of [caseFilePath(type), testVarsPath(type)]) {
        expect({ path, exists: existsSync(join(ansible, path)) }).toEqual({ path, exists: true });
      }
    }
  });

  test.each(scopes)('every case of %s has a break, or says why it has none', (scope) => {
    for (const one of caseFile(scope).cases) {
      expect({
        id: one.id,
        either: (one.break === undefined) !== (one.noBreak === undefined),
      }).toEqual({ id: one.id, either: true });
    }
  });

  test.each(nodeTypes)(
    "%s's test vars name only values puni makes for a test VM, and fill",
    (type) => {
      const text = read(testVarsPath(type));
      const named = [...text.matchAll(/\$\{puni:([a-z_]+)\}/gu)].map(([, name]) => name);
      for (const name of named) expect(testVarsFixtures).toContain(name as never);
      const values = Object.fromEntries(testVarsFixtures.map((name) => [name, `<${name}>`]));
      expect(JSON.stringify(filledTestVars(testVarsPath(type), text, values))).not.toContain(
        '${puni:',
      );
    },
  );

  test.each(nodeTypes)(
    "%s's scenarios run with values the test has, and its prepare script exists",
    (type) => {
      const joined = joinCaseFiles(caseFile('common'), caseFile(type));
      const vars = JSON.parse(read(testVarsPath(type))) as Record<string, unknown>;
      for (const scenario of joined.scenarios) {
        if (scenario.args === undefined) continue;
        const args = scenarioArguments(scenario.args, {
          ...{ vm: 't9x1', firstChangeId: 'id', image: 'image', vars },
        });
        expect({ path: scenario.path, args: 'problem' in args ? args.problem : 'ok' }).toEqual({
          path: scenario.path,
          args: 'ok',
        });
      }
      if (joined.prepare !== undefined) {
        expect(statSync(join(ansible, joined.prepare)).mode & 0o111).toBe(0o111);
      }
    },
  );
});

describe('[p10] the verify play', () => {
  const play = parse(read('tests/verify.yml'), { version: '1.1' }) as {
    tasks: Record<string, unknown>[];
  }[];
  const tasks = play.flatMap((one) => one.tasks);

  test('names every task the report reads', () => {
    const names = tasks.map((task) => String(task['name']));
    expect(Object.values(verifyTasks).filter((name) => !names.includes(name))).toEqual([]);
  });

  test('runs only modules that read, and every command it runs changes nothing', () => {
    expect(verifyPlayProblem(read('tests/verify.yml'))).toBeUndefined();
  });
});

describe('[p10] the baseline', () => {
  test('is of the test image versions.json locks', () => {
    const versions = JSON.parse(read('versions.json')) as { testImage: { version: string } };
    expect(readBaseline(baselinePath, read(baselinePath)).image).toBe(versions.testImage.version);
  });
});

describe('[p10] the Bun every node runs', () => {
  test("is the version of the repository's .bun-version, which versions.json locks", () => {
    const versions = JSON.parse(read('versions.json')) as {
      bun: { version: string; url: string; checksum: string };
    };
    const pinned = readFileSync(join(ansible, '..', '..', '.bun-version'), 'utf8').trim();
    expect(versions.bun.version).toBe(pinned);
    expect(versions.bun.url).toBe(
      `https://github.com/oven-sh/bun/releases/download/bun-v${pinned}/bun-linux-x64.zip`,
    );
    expect(versions.bun.checksum).toMatch(/^sha256:[0-9a-f]{64}$/u);
  });
});
