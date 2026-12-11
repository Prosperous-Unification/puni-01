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
