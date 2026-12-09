import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readDocType } from '@puni-monorepo/shared-checkout';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';
import { listCommands } from '@puni-monorepo/shared-command';
import * as builtins from '@puni-monorepo/workflow-builtins';
import { type PuniTestInProcessCli, openInProcessPuni } from './in-process.test-host';
import { puniProgram } from './root-parser';
import { makeStateRepository } from './repository.test-host';

const scratchDirectories = removeScratchDirectoriesAfterEach();

let puni: PuniTestInProcessCli;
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

test('[p20] installs the bundled skills for both project discovery directories', async () => {
  const installed = await puni.run(['burokrat', 'skills', 'install'], root);
  expect([installed.code, installed.stderr]).toEqual([0, '']);
  for (const skill of [
    'puni-plan',
    'puni-build',
    'puni-review',
    'puni-converge',
    'puni-infra-test',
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

test('[p20] selects a harness and refuses to replace an edited skill', async () => {
  const onlyClaude = await puni.run(
    ['burokrat', 'skills', 'install', '--platform', 'claude'],
    root,
  );
  expect([onlyClaude.code, onlyClaude.stderr]).toEqual([0, '']);

  const path = '.claude/skills/puni-review/SKILL.md';
  writeFileSync(join(root, path), 'authored locally\n');
  const conflicted = await puni.run(['burokrat', 'skills', 'install'], root);
  expect(conflicted.code).toBe(1);
  expect(conflicted.stderr).toContain(path);
  expect(readFileSync(join(root, path), 'utf8')).toBe('authored locally\n');
  expect(existsSync(join(root, '.agents'))).toBe(false);
});

test('[p20] every puni command line an installed skill names is a command of the command tree, or below one', async () => {
  expect(
    (await puni.run(['burokrat', 'skills', 'install', '--platform', 'claude'], root)).code,
  ).toBe(0);
  const paths = listCommands(puniProgram).map(({ path }) => path);
  const commands = paths.filter((path) => !paths.some((other) => other.startsWith(`${path} `)));
  const named: string[] = [];
  for (const skill of readdirSync(join(root, '.claude/skills'))) {
    const text = readFileSync(join(root, '.claude/skills', skill, 'SKILL.md'), 'utf8');
    for (const [, words] of text.matchAll(/(?:`|^)(puni(?: [a-z][a-z-]*)+)/gmu)) {
      if (words !== undefined) named.push(words);
    }
  }
  expect(named).toContain('puni workflow run');
  expect(
    named.filter((words) => !commands.some((command) => `${words} `.startsWith(`${command} `))),
  ).toEqual([]);
});

test('[p20] every puni command and flag a skill or a workflow step prompt names exists', async () => {
  await puni.run(['burokrat', 'skills', 'install', '--platform', 'claude'], root);
  const checkout = new URL('../../../../', import.meta.url).pathname;
  const builtins = join(checkout, 'libs/puni/workflow/builtins/src');
  const texts = [
    ...readdirSync(join(root, '.claude/skills')).map((skill) =>
      readFileSync(join(root, '.claude/skills', skill, 'SKILL.md'), 'utf8'),
    ),
    ...readdirSync(builtins)
      .filter((name) => name.endsWith('.md'))
      .map((name) => readFileSync(join(builtins, name), 'utf8')),
  ];
  const commands = listCommands(puniProgram).map(({ path }) => path);
  const given = texts.flatMap((text) =>
    [...text.matchAll(/(?:`|^)(puni(?: [a-z][a-z-]*)+)([^`\n]*)/gmu)].flatMap(
      ([, words = '', rest = '']) => {
        const command = commands
          .filter((path) => `${words} `.startsWith(`${path} `))
          .toSorted((a, b) => b.length - a.length)[0];
        const isGroup = commands.some((path) => path.startsWith(`${String(command)} `));
        return command === undefined || (isGroup && words !== command)
          ? [{ command: words, flag: '' }]
          : [...`${words}${rest}`.matchAll(/(?:^|\s)(--[a-z][a-z-]*)/gu)].map(([, flag = '']) => ({
              command,
              flag,
            }));
      },
    ),
  );
  expect(given.length).toBeGreaterThan(0);
  const unknown: string[] = [];
  for (const { command, flag } of given) {
    if (flag === '') {
      unknown.push(command);
      continue;
    }
    const help = await puni.run([...command.split(' ').slice(1), '--help'], root);
    if (!help.stdout.includes(flag)) unknown.push(`${command} ${flag}`);
  }
  expect(unknown).toEqual([]);
});

test('[p30] every workflow puni ships is started by a skill of at most 300 words that leaves driving it to puni-workflow', async () => {
  await puni.run(['burokrat', 'skills', 'install', '--platform', 'claude'], root);
  const listed = await puni.run(['workflow', 'list', '--json'], root);
  const workflows = [...listed.stdout.matchAll(/"name":\s*"([a-z-]+)","description"/gu)].map(
    ([, name]) => name ?? '',
  );
  expect(workflows.toSorted()).toEqual(
    Object.entries(builtins)
      .filter(([key]) => key.endsWith('Workflow'))
      .map(([, workflow]) => (workflow as { name: string }).name)
      .toSorted(),
  );
  const wrappers = readdirSync(join(root, '.claude/skills'))
    // puni-infra-test starts no workflow: it says which commands test and verify a node.
    .filter((skill) => skill !== 'puni-workflow' && skill !== 'puni-infra-test')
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

test('[p30] no installed skill holds a step prompt a workflow carries: each paragraph has one home', async () => {
  await puni.run(['burokrat', 'skills', 'install', '--platform', 'claude'], root);
  const checkout = new URL('../../../../', import.meta.url).pathname;
  const paragraphs = [
    'plan-draft',
    'plan-explore',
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
