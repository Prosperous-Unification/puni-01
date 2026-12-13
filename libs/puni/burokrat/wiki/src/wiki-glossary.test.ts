import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { checkoutModule, formatRegistry, glossaryRemedy } from '@puni-monorepo/shared-checkout';
import { type PuniNxExports, nxModule } from '@puni-monorepo/shared-nx';
import {
  fixtureRemotes,
  nodeHostModule,
  removeScratchDirectoriesAfterEach,
  runTestCliCommand,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import { wikiCommandBindings } from './group';
import { burokratWikiModule } from './module';
import { makeRepository } from './wiki.test-host';

let root = '';

const container = DiBag.createBuilder()
  .withInstalledModules([nodeHostModule, checkoutModule, nxModule, burokratWikiModule])
  .withServices({ projectSources: ({ nxProjectSource }: PuniNxExports) => [nxProjectSource] })
  .buildContainer();

afterAll(async () => {
  await container.close();
});

const services = () => container.resolve('burokratWikiServices');

function runGlossary(term?: string, cwd = root) {
  return runTestCliCommand(
    { commands: wikiCommandBindings, services: services() },
    'burokrat wiki glossary',
    { kind: 'burokrat wiki glossary', term },
    cwd,
  );
}

function runMap(partition?: string) {
  return runTestCliCommand(
    { commands: wikiCommandBindings, services: services() },
    'burokrat wiki map',
    { kind: 'burokrat wiki map', partition },
    root,
  );
}

function writeGlossary(body: string): void {
  writeRepositoryFile(
    root,
    'wiki/concepts/glossary.md',
    `---\npuni-doc-type: wiki-page\ntitle: Glossary\nread-when: naming a shared concept\n---\n\n# Glossary\n\n${body}`,
  );
}

const glossary = [
  '## Leaf',
  '',
  'A work item delivered whole, as one [run](#run) of [the app](../../apps/one/src/index.ts)',
  'builds it; see [the guide](https://example.invalid/leaf).',
  '',
  '- Aliases: plan leaf',
  '- Rejected: leaf task',
  '',
  '## Run',
  '',
  'One execution of a workflow.',
  '',
].join('\n');

const leafEntry = (note: string[]): string =>
  [
    '# Leaf',
    '',
    ...note,
    'A work item delivered whole, as one [run](wiki/concepts/glossary.md#run) of [the app](apps/one/src/index.ts)',
    'builds it; see [the guide](https://example.invalid/leaf).',
    '',
    '- Aliases: plan leaf',
    '- Rejected: leaf task',
    '- Entry: wiki/concepts/glossary.md#leaf',
    '',
  ].join('\n');

const scratchDirectories = removeScratchDirectoriesAfterEach();

beforeEach(() => {
  root = makeRepository(scratchDirectories);
  writeGlossary(glossary);
});

describe('the wiki glossary command', () => {
  test('[p20] with no term it lists every term, linked to its entry, with its aliases', async () => {
    expect(await runGlossary(undefined, join(root, 'apps/one'))).toEqual({
      code: 0,
      stdout: [
        '# Glossary',
        '',
        '- [Leaf](wiki/concepts/glossary.md#leaf), also plan leaf',
        '- [Run](wiki/concepts/glossary.md#run)',
        '',
        'Print a term with `puni burokrat wiki glossary <term>`.',
        '',
      ].join('\n'),
      stderr: '',
    });
  });

  test('[p20] a term in any case and spacing prints its entry, its links from the repository root', async () => {
    expect(await runGlossary('  LEAF ')).toEqual({ code: 0, stdout: leafEntry([]), stderr: '' });
  });

  test('[p20] an alias or rejected wording prints the entry of its term, saying which it was', async () => {
    expect(await runGlossary('Plan-Leaf')).toEqual({
      code: 0,
      stdout: leafEntry(['plan leaf is an alias of Leaf.', '']),
      stderr: '',
    });
    expect((await runGlossary('leaf_task')).stdout).toBe(
      leafEntry(['The glossary rejects "leaf task"; write Leaf.', '']),
    );
  });

  test('[p20] a name the glossary does not hold is refused with exit 2, naming its terms and the listing command', async () => {
    writeRepositoryFile(root, 'package.json', JSON.stringify({ scripts: { puni: 'bun x.ts' } }));
    const refusal =
      'its terms: Leaf, Run; `bun run puni burokrat wiki glossary` lists them with their aliases\n';
    expect(await runGlossary('leaves')).toEqual({
      code: 2,
      stdout: '',
      stderr: `error: the glossary has no term, alias or rejected wording "leaves"; ${refusal}`,
    });
    expect((await runGlossary('')).stderr).toBe(
      `error: the glossary has no term, alias or rejected wording ""; ${refusal}`,
    );
  });

  test('[p20] a repository with no glossary is one error line naming the missing file, exit 1', async () => {
    root = makeRepository(scratchDirectories);
    expect(await runGlossary()).toEqual({
      code: 1,
      stdout: '',
      stderr:
        'error: this repository keeps no glossary: wiki/concepts/glossary.md is missing; fix: add it as a wiki page, a ## heading for each term\n',
    });
  });

  test('[p20] a glossary missing on the new pin gets sectioned-document guidance', async () => {
    root = makeRepository(scratchDirectories);
    writeRepositoryFile(root, 'puni.json', formatRegistry('system-state', fixtureRemotes, 19));
    const guidance = await runGlossary();
    expect(guidance.code).toBe(1);
    expect(guidance.stderr).toContain('puni-doc-type: wiki-glossary');
    expect(guidance.stderr).toContain('### heading');
  });

  test('[p20] a defective glossary is one error line naming each defect, exit 1', async () => {
    writeGlossary('## Leaf\n\n- Aliases: run\n\n## Run\n\nText.\n');
    expect(await runGlossary('run')).toEqual({
      code: 1,
      stdout: '',
      stderr: `error: wiki/concepts/glossary.md: line 9 defines Leaf with no text; wiki/concepts/glossary.md: line 11 gives Leaf the alias run, which Run at line 13 already names; fix: ${glossaryRemedy}\n`,
    });
  });

  test('[p30] a puni.json declaring another repository type is refused with one error line and exit 1', async () => {
    writeRepositoryFile(root, 'puni.json', formatRegistry('system-records', fixtureRemotes, 1));
    expect(await runGlossary()).toEqual({
      code: 1,
      stdout: '',
      stderr: `error: wiki glossary needs the system-state repository; ${join(root, 'puni.json')} declares this-repo-type system-records\n`,
    });
  });

  test('[p20] the wiki map finds the glossary under its concepts section by its read-when', async () => {
    const page = '- naming a shared concept: [Glossary](wiki/concepts/glossary.md)\n';
    expect((await runMap()).stdout).toContain(`### Concepts\n\n`);
    expect((await runMap()).stdout).toContain(page);
    expect((await runMap('concepts')).stdout).toContain(page);
  });
});

describe('[p20] search in a legacy glossary', () => {
  const search = (query: string) =>
    runTestCliCommand(
      { commands: wikiCommandBindings, services: services() },
      'burokrat wiki glossary',
      { kind: 'burokrat wiki glossary', search: query, json: true },
      root,
    );

  test('matches visible link labels and aliases across fields, omitting destinations and rejected wording', async () => {
    const leaf = await search('APP plan');
    expect(JSON.parse(leaf.stdout)).toMatchObject([{ term: 'Leaf', section: null }]);
    for (const query of ['example.invalid', 'index.ts', 'leaf task']) {
      expect(JSON.parse((await search(query)).stdout)).toEqual([]);
    }
  });

  test('returns terms in page order when both definitions contain a query word', async () => {
    expect(JSON.parse((await search('one')).stdout)).toMatchObject([
      { term: 'Leaf' },
      { term: 'Run' },
    ]);
  });
});
