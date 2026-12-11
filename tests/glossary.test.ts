import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { glossaryPath, readGlossary } from '@puni-monorepo/shared-checkout';

const root = new URL('../', import.meta.url).pathname;

describe('[p20] the glossary of this repository', () => {
  const glossary = readGlossary(readFileSync(join(root, glossaryPath), 'utf8'));

  test('reads without defects and defines leaf, point, record and run', () => {
    expect(glossary.defects).toEqual([]);
    expect(glossary.entries.map(({ term, anchor }) => [term, anchor])).toEqual([
      ['Leaf', 'leaf'],
      ['Point', 'point'],
      ['Record', 'record'],
      ['Run', 'run'],
    ]);
  });

  test('links each definition to the code that holds the concept', () => {
    for (const { term, definition } of glossary.entries) {
      expect({ term, links: definition.join('\n').includes('](../../libs/') }).toEqual({
        term,
        links: true,
      });
    }
  });
});
