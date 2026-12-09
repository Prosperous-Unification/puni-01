import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { nodeTypes } from './nodes';
import { caseFilePath, joinCaseFiles, readCaseFile, type PuniCaseScope } from './verify-cases';
import { playbookRoles } from './verify-inputs';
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
    const reading = new Set([
      'ansible.builtin.include_vars',
      'ansible.builtin.setup',
      'ansible.builtin.debug',
      'ansible.builtin.set_fact',
      'ansible.builtin.stat',
      'ansible.builtin.slurp',
      'ansible.builtin.getent',
      'ansible.builtin.command',
    ]);
    const keys = new Set([
      'name',
      'loop',
      'loop_control',
      'vars',
      'register',
      'when',
      'become',
      'changed_when',
      'failed_when',
      'ignore_errors',
      'no_log',
    ]);
    for (const task of tasks) {
      const modules = Object.keys(task).filter((key) => !keys.has(key));
      expect({ task: task['name'], modules: modules.filter((one) => !reading.has(one)) }).toEqual({
        task: task['name'],
        modules: [],
      });
      if ('ansible.builtin.command' in task) {
        expect({ task: task['name'], changed: task['changed_when'] }).toEqual({
          task: task['name'],
          changed: false,
        });
      }
    }
  });
});

describe('[p10] the baseline', () => {
  test('is of the test image versions.json locks', () => {
    const versions = JSON.parse(read('versions.json')) as { testImage: { version: string } };
    expect(readBaseline(baselinePath, read(baselinePath)).image).toBe(versions.testImage.version);
  });
});
