import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readDocType } from '@puni-monorepo/shared-checkout';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';
import { listCommands } from '@puni-monorepo/shared-command';
import { type InProcessPuni, openInProcessPuni } from './in-process.test-host';
import { puniProgram } from './root-parser';
import { makeStateRepository } from './repository.test-host';

const scratchDirectories = removeScratchDirectoriesAfterEach();

let puni: InProcessPuni;
let root: string;

beforeAll(() => {
  puni = openInProcessPuni();
});

afterAll(async () => {
  await puni.close();
});

beforeEach(() => {
  root = makeStateRepository(scratchDirectories);
});

test('installs the bundled skills for both project discovery directories', async () => {
  const installed = await puni.run(['burokrat', 'skills', 'install'], root);
  expect([installed.code, installed.stderr]).toEqual([0, '']);
  for (const skill of [
    'puni-findings',
    'puni-assessment',
    'puni-init-repo',
    'puni-inspect',
    'puni-intent',
    'puni-plan',
    'puni-build',
    'puni-review',
    'puni-workflow',
  ]) {
    const portablePath = `.agents/skills/${skill}/SKILL.md`;
    const claudePath = `.claude/skills/${skill}/SKILL.md`;
    const text = readFileSync(join(root, portablePath), 'utf8');
    expect(text).toStartWith(`---\nname: ${skill}\n`);
    expect(readDocType(text)).toEqual({ kind: 'declared', type: 'product' });
    expect(readFileSync(join(root, claudePath), 'utf8')).toBe(text);
    expect(installed.stdout).toContain(portablePath);
    expect(installed.stdout).toContain(claudePath);
  }
  expect(await puni.run(['burokrat', 'skills', 'install'], root)).toEqual({
    code: 0,
    stdout: 'PUNI skills are current.\n',
    stderr: '',
  });
});

test('selects a harness and refuses to replace an edited skill', async () => {
  const onlyClaude = await puni.run(
    ['burokrat', 'skills', 'install', '--platform', 'claude'],
    root,
  );
  expect([onlyClaude.code, onlyClaude.stderr]).toEqual([0, '']);

  const path = '.claude/skills/puni-findings/SKILL.md';
  writeFileSync(join(root, path), 'authored locally\n');
  const conflicted = await puni.run(['burokrat', 'skills', 'install'], root);
  expect(conflicted.code).toBe(1);
  expect(conflicted.stderr).toContain(path);
  expect(readFileSync(join(root, path), 'utf8')).toBe('authored locally\n');
  expect(existsSync(join(root, '.agents'))).toBe(false);
});

test('every puni command an installed skill names is a leaf of the command tree, or below one', async () => {
  expect(
    (await puni.run(['burokrat', 'skills', 'install', '--platform', 'claude'], root)).code,
  ).toBe(0);
  const paths = listCommands(puniProgram).map(({ path }) => path);
  const leaves = paths.filter((path) => !paths.some((other) => other.startsWith(`${path} `)));
  const named: string[] = [];
  for (const skill of readdirSync(join(root, '.claude/skills'))) {
    const text = readFileSync(join(root, '.claude/skills', skill, 'SKILL.md'), 'utf8');
    for (const [, words] of text.matchAll(/(?:`|^)(puni(?: [a-z][a-z-]*)+)/gmu)) {
      if (words !== undefined) named.push(words);
    }
  }
  expect(named).toContain('puni workflow run');
  expect(
    named.filter((words) => !leaves.some((leaf) => `${words} `.startsWith(`${leaf} `))),
  ).toEqual([]);
});

test('every workflow puni ships is started by a skill of at most 300 words that leaves driving it to puni-workflow', async () => {
  await puni.run(['burokrat', 'skills', 'install', '--platform', 'claude'], root);
  const listed = await puni.run(['workflow', 'list', '--json'], root);
  const workflows = [...listed.stdout.matchAll(/"name":\s*"([a-z-]+)","description"/gu)].map(
    ([, name]) => name ?? '',
  );
  expect(workflows).toContain('init-repo');
  const wrappers = readdirSync(join(root, '.claude/skills'))
    .filter((skill) => skill !== 'puni-workflow')
    .map((skill) => ({
      skill,
      text: readFileSync(join(root, '.claude/skills', skill, 'SKILL.md'), 'utf8'),
    }));
  for (const { skill, text } of wrappers) {
    expect([skill, text.includes('activate the installed `puni-workflow` skill')]).toEqual([
      skill,
      true,
    ]);
    expect([skill, text.split(/\s+/u).length <= 300]).toEqual([skill, true]);
  }
  expect(
    workflows.filter((name) => !wrappers.some(({ text }) => text.includes(`\`${name}\``))),
  ).toEqual([]);
});

test('no installed skill holds a step prompt a workflow carries: each paragraph has one home', async () => {
  await puni.run(['burokrat', 'skills', 'install', '--platform', 'claude'], root);
  const checkout = new URL('../../../../', import.meta.url).pathname;
  const paragraphs = [
    'inspect-ask',
    'inspect-assess',
    'inspect-conclude',
    'inspect-reassess',
    'intent-draft',
    'quick-plan-inspect',
    'plan-draft',
    'quick-plan-draft',
    'point-find',
    'point-merge',
    'point-score',
    'point-verify',
  ]
    .map((step) =>
      readFileSync(join(checkout, `libs/puni/workflow/builtins/src/${step}.md`), 'utf8'),
    )
    .join('\n\n')
    .split(/\n{2,}/u)
    .map((paragraph) => paragraph.replace(/\s+/gu, ' ').trim())
    .filter((paragraph) => paragraph.length > 80);
  expect(paragraphs.length).toBeGreaterThan(5);
  for (const skill of readdirSync(join(root, '.claude/skills'))) {
    const text = readFileSync(join(root, '.claude/skills', skill, 'SKILL.md'), 'utf8').replace(
      /\s+/gu,
      ' ',
    );
    for (const paragraph of paragraphs)
      expect([skill, text.includes(paragraph)]).toEqual([skill, false]);
  }
});
