import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { glossaryRemedy } from '@puni-monorepo/shared-checkout';
import {
  removeScratchDirectoriesAfterEach,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import { type PuniTestCheckHost, openCheckHost } from './check.test-host';
import { latestRulesVersion } from './rule-set.rule';
import { makeRepository } from './repository-pair.test-host';

const scratchDirectories = removeScratchDirectoriesAfterEach();

let root = '';
let host: PuniTestCheckHost;

beforeAll(() => {
  host = openCheckHost();
});

afterAll(async () => {
  await host.close();
});

beforeEach(() => {
  root = makeRepository(scratchDirectories, latestRulesVersion);
});

function writeWikiPage(path: string, title: string, body: string): void {
  writeRepositoryFile(
    root,
    path,
    `---\npuni-doc-type: wiki-page\ntitle: ${title}\nread-when: reading about ${title.toLowerCase()}\n---\n\n${body}`,
  );
}

/** Its front matter takes five lines and a blank one, so the first line of `body` is line 7. */
function writeGlossary(body: string): void {
  writeWikiPage('wiki/concepts/glossary.md', 'Glossary', body);
}

const glossary = [
  '## Leaf',
  '',
  'A work item delivered whole, as one [run](#run) of [the app](../../apps/one/src/index.ts) builds it.',
  '',
  '- Aliases: plan leaf',
  '- Rejected: leaf task, work-package',
  '',
  '## Run',
  '',
  'One execution of a workflow.',
  '',
].join('\n');

/** The finding lines of the whole check whose rule is one of `rules`, each without its remedy. */
async function findingsOf(...rules: readonly string[]): Promise<string[]> {
  const run = await host.runCheck({}, root);
  return run.stdout
    .split('\n')
    .filter((line) => rules.some((rule) => line.startsWith(`${rule} `)))
    .map((line) => line.split('; fix: ')[0] ?? line);
}

describe('[p20] the glossary rules', () => {
  test('a repository that keeps no glossary has opted out and passes', async () => {
    writeWikiPage('wiki/how-to/plan.md', 'Plan', 'A leaf task merges.\n');
    expect(await findingsOf('glossary.entries', 'glossary.wording')).toEqual([]);
  });

  test('a well-formed glossary passes, its own rejected list included', async () => {
    writeGlossary(glossary);
    const run = await host.runCheck({}, root);
    expect(run.stdout).not.toContain('glossary.');
    expect(run.stdout).not.toContain('links.resolve');
  });

  test('glossary.entries names the glossary, the line and the terms of each malformed entry or collision', async () => {
    writeGlossary(
      [
        '## Leaf',
        '',
        '- Aliases: plan leaf',
        '',
        '## Run',
        '',
        'One execution.',
        '',
        '- Aliases: Plan-Leaf',
        '- Rejected: leaf',
        '',
        '## run',
        '',
        'Again.',
        '',
      ].join('\n'),
    );
    const run = await host.runCheck({}, root);
    expect(run.code).toBe(1);
    expect(run.stdout).toContain(
      `glossary.entries wiki/concepts/glossary.md: line 7 defines Leaf with no text; fix: ${glossaryRemedy}\n`,
    );
    expect((await findingsOf('glossary.entries')).sort()).toEqual(
      [
        'glossary.entries wiki/concepts/glossary.md: line 7 defines Leaf with no text',
        'glossary.entries wiki/concepts/glossary.md: line 15 gives Run the alias Plan-Leaf, which an alias of Leaf at line 7 already names',
        'glossary.entries wiki/concepts/glossary.md: line 16 rejects leaf for Run, but Leaf at line 7 names it',
        'glossary.entries wiki/concepts/glossary.md: line 18 heads run, which Run at line 11 already names',
      ].sort(),
    );
  });

  test('glossary.wording finds rejected wording only as whole words of wiki prose', async () => {
    writeGlossary(glossary);
    writeRepositoryFile(root, 'apps/one/leaf-task.txt', 'notes\n');
    writeWikiPage(
      'wiki/how-to/plan.md',
      'Plan',
      [
        'A leaf task merges.',
        'Then a Leaf-Task, then a WORK PACKAGE.',
        'Leaf tasks, subleaf task, leaf task-list and work-package_x are other words.',
        'Code says `leaf task`, a page says "leaf task" or “leaf task” to talk about it.',
        'A leaf `example` task and a leaf "example" task are separate words.',
        'A leaf <!-- example --> task is separate too.',
        'See [the notes](../../apps/one/leaf-task.txt) and <https://leaf-task.invalid/leaf-task>.',
        '',
        '```text',
        'leaf task',
        '```',
        '',
        '    leaf task',
        '',
        '<!-- leaf task -->',
        '',
      ].join('\n'),
    );
    writeRepositoryFile(root, 'README.md', '# demo\n\nNo leaf task here is judged.\n');
    expect(await findingsOf('glossary.wording')).toEqual([
      'glossary.wording wiki/how-to/plan.md: line 7 writes "leaf task", which the glossary rejects for Leaf',
      'glossary.wording wiki/how-to/plan.md: line 8 writes "Leaf-Task", which the glossary rejects for Leaf',
      'glossary.wording wiki/how-to/plan.md: line 8 writes "WORK PACKAGE", which the glossary rejects for Leaf',
    ]);
    const run = await host.runCheck({}, root);
    expect(run.stdout).toContain(
      'line 7 writes "leaf task", which the glossary rejects for Leaf; fix: write Leaf (wiki/concepts/glossary.md#leaf), or put the wording in double quotes where the page talks about it\n',
    );
  });

  test('a renamed term passes once its entry and every link to it change in the same change', async () => {
    writeGlossary(glossary);
    writeWikiPage(
      'wiki/how-to/plan.md',
      'Plan',
      'Each [run](../concepts/glossary.md#run) builds a leaf task.\n',
    );
    expect(await findingsOf('glossary.wording', 'links.resolve')).toEqual([
      'glossary.wording wiki/how-to/plan.md: line 7 writes "leaf task", which the glossary rejects for Leaf',
    ]);

    writeGlossary(glossary.replace('## Run', '## Execution').replace('(#run)', '(#execution)'));
    expect(await findingsOf('glossary.entries', 'glossary.wording', 'links.resolve')).toEqual([
      'glossary.wording wiki/how-to/plan.md: line 7 writes "leaf task", which the glossary rejects for Leaf',
      'links.resolve wiki/how-to/plan.md: links to ../concepts/glossary.md#run, but wiki/concepts/glossary.md has no heading with the anchor #run',
    ]);

    writeWikiPage(
      'wiki/how-to/plan.md',
      'Plan',
      'Each [execution](../concepts/glossary.md#execution) builds a leaf.\n',
    );
    expect(await findingsOf('glossary.entries', 'glossary.wording', 'links.resolve')).toEqual([]);
  });

  test("links.resolve judges the glossary's links to code and to its own entries", async () => {
    writeGlossary(
      glossary
        .replace('(../../apps/one/src/index.ts)', '(../../apps/one/src/gone.ts)')
        .replace('(#run)', '(#runs)'),
    );
    expect(await findingsOf('links.resolve')).toEqual([
      'links.resolve wiki/concepts/glossary.md: links to #runs, but wiki/concepts/glossary.md has no heading with the anchor #runs',
      'links.resolve wiki/concepts/glossary.md: links to missing ../../apps/one/src/gone.ts',
    ]);
  });
});

describe('[p30] the glossary rules and older pins', () => {
  test('a repository pinned before rules version 18 is not judged by them', async () => {
    root = makeRepository(scratchDirectories, 17);
    writeGlossary('## Leaf\n\n- Rejected: leaf task\n\n## leaf\n\nAgain.\n');
    writeWikiPage('wiki/how-to/plan.md', 'Plan', 'A leaf task merges.\n');
    expect(await findingsOf('glossary.entries', 'glossary.wording')).toEqual([]);
    expect((await host.runCheck({}, root)).stdout).toContain(
      'later rules versions add or change: glossary.entries, glossary.wording, glossary.words;',
    );
  });
});

describe('[p20] the typed glossary at the document kind pin', () => {
  const path = 'wiki/concepts/glossary.md';
  const header =
    '---\npuni-doc-type: wiki-glossary\ntitle: Glossary\nread-when: looking up terms\n---\n';
  const body = '## PUNI terms\n### Node\nMachine.\n\n## General terms\n### Run\nExecution.\n';
  const withinCap =
    header + body + 'word '.repeat(1500 - (header + body).trim().split(/\s+/u).length);

  test('accepts exactly 1500 words and reports the count, path and remedy one word beyond', async () => {
    writeRepositoryFile(root, path, withinCap);
    expect(
      await findingsOf('docs.type', 'docs.words', 'glossary.words', 'glossary.entries'),
    ).toEqual([]);
    writeRepositoryFile(root, path, withinCap + 'extra');
    expect(await findingsOf('glossary.words')).toEqual([
      `glossary.words ${path}: has 1501 words; at most 1500`,
    ]);
  });

  test('refuses the kind elsewhere and retains the ordinary budget on legacy glossaries', async () => {
    writeRepositoryFile(root, 'wiki/concepts/extra.md', header + body);
    writeGlossary('## Leaf\n\n' + 'word '.repeat(500));
    expect(await findingsOf('docs.type')).toEqual([
      `docs.type wiki/concepts/extra.md: declares puni-doc-type wiki-glossary, which lives only at ${path} in the system-state repository`,
    ]);
    expect(await findingsOf('docs.words')).toHaveLength(1);
    expect(await findingsOf('glossary.words')).toEqual([]);
  });

  test('a pin older than the kind judges the page as no documentation', async () => {
    const dated = header + body.replace('Machine.', 'Machine since 2031-04-05.');
    writeRepositoryFile(root, path, dated);
    expect(await findingsOf('history.date')).toHaveLength(1);
    root = makeRepository(scratchDirectories, 18);
    writeRepositoryFile(root, path, dated);
    expect((await findingsOf('docs.type'))[0]).toContain('"wiki-glossary", which is no type');
    expect(await findingsOf('history.date')).toEqual([]);
  });

  test('pin 18 retains its document kinds and legacy entry and wording checks', async () => {
    root = makeRepository(scratchDirectories, 18);
    writeRepositoryFile(root, path, withinCap + 'extra');
    expect(await findingsOf('glossary.words')).toEqual([]);
    expect((await findingsOf('docs.type'))[0]).toContain('"wiki-glossary", which is no type');
    writeGlossary(glossary);
    writeWikiPage('wiki/how-to/plan.md', 'Plan', 'A leaf task.\n');
    expect(await findingsOf('glossary.entries', 'docs.type')).toEqual([]);
    expect(await findingsOf('glossary.wording')).toHaveLength(1);
  });
});
