import { afterAll, describe, expect, test } from 'bun:test';
import {
  removeScratchDirectoriesAfterEach,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import { createPuniContainer, puniHostOf } from './composition';
import { runPuni } from './main';
import { makeStateRepository } from './repository.test-host';

const scratchDirectories = removeScratchDirectoriesAfterEach();
const container = createPuniContainer();
afterAll(() => container.close());
const glossaryPath = 'wiki/concepts/glossary.md';
const pagePath = 'wiki/concepts/working-with-runs.md';
const glossary = `---
puni-doc-type: wiki-page
title: Glossary
read-when: looking up a shared term
---

# Glossary

## workflow run

An attempt to carry out a workflow.

- Aliases: workflow execution
- Rejected: workflow instance

## leaf

A plan item with its own deliverable.
`;

function wiki(...args: readonly string[]) {
  return ['burokrat', 'wiki', ...args];
}

async function runIn(cwd: string, args: readonly string[]) {
  let stdout = '';
  let stderr = '';
  const code = await runPuni(
    args,
    {
      cwd,
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
    },
    puniHostOf(container),
  );
  return { code, stdout, stderr };
}

function repositoryWithGlossary(text = glossary): string {
  const root = makeStateRepository(scratchDirectories);
  writeRepositoryFile(root, glossaryPath, text);
  return root;
}

async function checkReportOf(root: string): Promise<string> {
  const checked = await runIn(root, ['burokrat', 'check']);
  expect(checked.stderr).toBe('');
  return checked.stdout;
}

describe('[p20] the Burokrat wiki glossary through the CLI', () => {
  test('the wiki map finds it and lookup lists canonical terms and resolves aliases', async () => {
    const root = repositoryWithGlossary();
    expect((await runIn(root, wiki('map', 'concepts'))).stdout).toContain(
      `[Glossary](${glossaryPath})`,
    );
    const list = await runIn(root, wiki('glossary'));
    expect(list.code).toBe(0);
    expect(list.stdout).toContain('workflow run');
    expect(list.stdout).toContain('leaf');
    const alias = await runIn(root, wiki('glossary', 'Workflow Execution'));
    expect(alias.code).toBe(0);
    expect(alias.stdout).toContain('An attempt to carry out a workflow.');
    expect(alias.stdout).toContain(`${glossaryPath}#workflow-run`);
  });

  test('missing terms and repositories without a glossary have actionable diagnostics', async () => {
    const unknown = await runIn(repositoryWithGlossary(), wiki('glossary', 'unlisted'));
    expect(unknown.code).not.toBe(0);
    expect(unknown.stderr).toContain('unlisted');
    expect(unknown.stderr).toContain('burokrat wiki glossary');
    const missing = await runIn(makeStateRepository(scratchDirectories), wiki('glossary'));
    expect(missing.code).not.toBe(0);
    expect(missing.stderr).toContain(glossaryPath);
  });

  test('the gate rejects an alias collision, a bad glossary link and a rejected phrase only as whole words of prose, and passes once the page writes the term', async () => {
    const root = repositoryWithGlossary(
      glossary.replace(
        'A plan item with its own deliverable.',
        'A plan item with its own deliverable.\n\n- Aliases: workflow execution',
      ),
    );
    const collision = await checkReportOf(root);
    expect(collision).toContain(`glossary.entries ${glossaryPath}`);
    expect(collision).toContain('workflow execution');

    writeRepositoryFile(
      root,
      glossaryPath,
      glossary.replace('An attempt', '[An attempt](missing.md)'),
    );
    const badLink = await checkReportOf(root);
    expect(badLink).toContain(`links.resolve ${glossaryPath}`);
    expect(badLink).toContain('missing.md');

    writeRepositoryFile(root, glossaryPath, glossary);
    const page = `---
puni-doc-type: wiki-page
title: Working with runs
read-when: checking a run
---

# Working with runs

A workflow instance starts here.

The command example uses \`workflow instance\`.
Workflow instances, a workflow-instance-pool and "workflow instance" are other words.
`;
    writeRepositoryFile(root, pagePath, page);
    const rejected = (await checkReportOf(root))
      .split('\n')
      .filter((line) => line.startsWith('glossary.wording'));
    expect(rejected).toEqual([
      `glossary.wording ${pagePath}: line 9 writes "workflow instance", which the glossary rejects for workflow run; fix: write workflow run (${glossaryPath}#workflow-run), or put the wording in double quotes where the page talks about it`,
    ]);
    writeRepositoryFile(root, pagePath, page.replace('A workflow instance', 'A workflow run'));
    expect(await checkReportOf(root)).not.toContain('glossary.');
  });
});

const sectionedGlossary = glossary
  .replace('wiki-page', 'wiki-glossary')
  .replace('## workflow run', '## PUNI terms\n\n### workflow run')
  .replace('## leaf', '## General terms\n\n### leaf');

describe('[p20] the sectioned glossary through the CLI', () => {
  test('discovers the typed page and resolves all three exact names to the original anchor', async () => {
    const root = repositoryWithGlossary(sectionedGlossary);
    expect((await runIn(root, wiki('map', 'concepts'))).stdout).toContain(
      `[Glossary](${glossaryPath})`,
    );
    for (const name of ['Workflow-Run', 'workflow_execution', 'workflow instance']) {
      const lookup = await runIn(root, wiki('glossary', name));
      expect(lookup.code).toBe(0);
      expect(lookup.stdout).toContain(`${glossaryPath}#workflow-run`);
    }
  });

  test('search combines alias and definition tokens and shares its section filter with listing', async () => {
    const root = repositoryWithGlossary(sectionedGlossary);
    const search = await runIn(
      root,
      wiki('glossary', '--section', 'puni', '--search', 'EXECUTION carry', '--json'),
    );
    expect(search.code).toBe(0);
    const entry = {
      term: 'workflow run',
      section: 'puni',
      anchor: 'workflow-run',
      definition: ['An attempt to carry out a workflow.'],
      aliases: ['workflow execution'],
      rejected: ['workflow instance'],
    };
    expect(JSON.parse(search.stdout)).toEqual([entry]);
    const exact = await runIn(root, wiki('glossary', 'workflow execution', '--json'));
    expect(JSON.parse(exact.stdout)).toEqual({
      ...entry,
      match: 'alias',
      matched: 'workflow execution',
    });
    const list = await runIn(root, wiki('glossary', '--section', 'general'));
    expect(list.stdout).toContain(`[leaf](${glossaryPath}#leaf)`);
    expect(list.stdout).not.toContain('#workflow-run');
    const excluded = await runIn(
      root,
      wiki('glossary', '--search', 'execution', '--section', 'general', '--json'),
    );
    expect(JSON.parse(excluded.stdout)).toEqual([]);
  });

  test('a bare listing groups the terms under their sections, and an empty search says so', async () => {
    const root = repositoryWithGlossary(sectionedGlossary);
    const footer = 'Print a term with `puni burokrat wiki glossary <term>`.\n';
    expect(await runIn(root, wiki('glossary'))).toEqual({
      code: 0,
      stdout: `# Glossary\n\n## PUNI terms\n\n- [workflow run](${glossaryPath}#workflow-run), also workflow execution\n\n## General terms\n\n- [leaf](${glossaryPath}#leaf)\n\n${footer}`,
      stderr: '',
    });
    expect(await runIn(root, wiki('glossary', '--search', 'zebra'))).toEqual({
      code: 0,
      stdout: `# Glossary\n\nNo matching terms.\n\n${footer}`,
      stderr: '',
    });
  });

  test.each([
    ['Workflow-Run', 'term', 'workflow run'],
    ['WORKFLOW EXECUTION', 'alias', 'workflow execution'],
    ['workflow_instance', 'rejected', 'workflow instance'],
  ])('a JSON lookup of %s says the %s it matched', async (name, match, matched) => {
    const root = repositoryWithGlossary(sectionedGlossary);
    const lookup = await runIn(root, wiki('glossary', name, '--json'));
    expect(JSON.parse(lookup.stdout)).toMatchObject({ term: 'workflow run', match, matched });
  });

  test('inline and reference links print from the repository root in text and JSON, and code as written', async () => {
    const written = [
      'Held by [the app](../../apps/one/src/index.ts "App"), [a run](#workflow-run) and [its source][app].',
      '',
      '[app]: <../../apps/one/src/index.ts> "App"',
      '[run]: #workflow-run',
      '[site]: https://example.invalid/leaf',
      '',
      'Write `[the app](../../apps/one/src/index.ts)` for it.',
      '',
      '```md',
      '[app]: ../../apps/one/src/index.ts',
      '[the app](../../apps/one/src/index.ts)',
      '```',
    ];
    const printed = [
      `Held by [the app](apps/one/src/index.ts "App"), [a run](${glossaryPath}#workflow-run) and [its source][app].`,
      '',
      '[app]: <apps/one/src/index.ts> "App"',
      `[run]: ${glossaryPath}#workflow-run`,
      ...written.slice(4),
    ];
    const root = repositoryWithGlossary(
      sectionedGlossary.replace('A plan item with its own deliverable.', written.join('\n')),
    );
    expect((await runIn(root, wiki('glossary', 'leaf'))).stdout).toBe(
      `# leaf\n\n${printed.join('\n')}\n\n- Entry: ${glossaryPath}#leaf\n`,
    );
    const exact = await runIn(root, wiki('glossary', 'leaf', '--json'));
    expect(JSON.parse(exact.stdout)).toMatchObject({ definition: printed });
    const list = await runIn(root, wiki('glossary', '--section', 'general', '--json'));
    expect(JSON.parse(list.stdout)).toMatchObject([{ definition: printed }]);
  });

  test('an entry brings along the declarations elsewhere on the page that its links use, and no other', async () => {
    const root = repositoryWithGlossary(
      sectionedGlossary
        .replace(
          '## PUNI terms',
          '[app]: ../../apps/one/src/index.ts "App"\n[other]: ../other.md\n\n## PUNI terms',
        )
        .replace('An attempt to carry out a workflow.', 'Started by [the app][app].')
        .replace(
          'A plan item with its own deliverable.',
          'Held by [The App][APP] and [own].\n\n[own]: ?plain=1#leaf',
        ),
    );
    const shared = ['', '[app]: apps/one/src/index.ts "App"'];
    const list = await runIn(root, wiki('glossary', '--json'));
    expect(JSON.parse(list.stdout)).toMatchObject([
      { definition: ['Started by [the app][app].', ...shared] },
      {
        definition: [
          'Held by [The App][APP] and [own].',
          '',
          `[own]: ${glossaryPath}?plain=1#leaf`,
          ...shared,
        ],
      },
    ]);
    const exact = await runIn(root, wiki('glossary', 'workflow run'));
    expect(exact.stdout).toContain(`Started by [the app][app].\n${shared.join('\n')}\n`);
  });

  test('search finds a word of a definition written in a code block', async () => {
    const root = repositoryWithGlossary(
      sectionedGlossary.replace(
        'A plan item with its own deliverable.',
        '```text\nzebra machine\n```',
      ),
    );
    const found = await runIn(root, wiki('glossary', '--search', 'zebra'));
    expect(found.code).toBe(0);
    expect(found.stdout).toContain(`[leaf](${glossaryPath}#leaf)`);
    expect(found.stdout).not.toContain('#workflow-run');
  });

  test('a section filter on a glossary without sections is refused with its remedy', async () => {
    const root = repositoryWithGlossary();
    for (const filter of [[], ['--json'], ['--search', 'plan']]) {
      expect(await runIn(root, wiki('glossary', '--section', 'puni', ...filter))).toEqual({
        code: 2,
        stdout: '',
        stderr: `error: --section needs a glossary with sections, and ${glossaryPath} has none; fix: leave --section out, or make the page a wiki-glossary, which rules version 19 added\n`,
      });
    }
  });

  test('explains invalid combinations and blank searches', async () => {
    const root = repositoryWithGlossary(sectionedGlossary);
    for (const [args, guidance] of [
      [['leaf', '--search', 'plan'], 'exact lookup'],
      [['leaf', '--section', 'general'], 'exact lookup'],
      [['--search', '  '], 'give --search at least one word'],
    ] as const) {
      const refusal = await runIn(root, wiki('glossary', ...args));
      expect(refusal.code).toBe(2);
      expect(refusal.stderr).toContain(guidance);
    }
  });

  test('checks the independent cap, ordinary pages, and malformed glossary sections', async () => {
    const root = repositoryWithGlossary(sectionedGlossary + ' word'.repeat(550));
    writeRepositoryFile(
      root,
      pagePath,
      glossary.replace(/# Glossary[\s\S]*/u, '# Working with runs\n\n' + 'word '.repeat(550)),
    );
    const report = await checkReportOf(root);
    expect(report).toContain(`docs.words ${pagePath}`);
    expect(report).not.toContain(`docs.words ${glossaryPath}`);
    expect(report).not.toContain(`glossary.words ${glossaryPath}`);
    expect(report).not.toContain(`docs.type ${glossaryPath}`);
    expect(report).not.toContain(`glossary.entries ${glossaryPath}`);
    writeRepositoryFile(root, glossaryPath, sectionedGlossary + ' word'.repeat(1500));
    expect(await checkReportOf(root)).toContain('at most 1500');
    writeRepositoryFile(
      root,
      glossaryPath,
      sectionedGlossary.replace('## General terms', '## Other'),
    );
    expect(await checkReportOf(root)).toContain(`glossary.entries ${glossaryPath}`);
  });
});
