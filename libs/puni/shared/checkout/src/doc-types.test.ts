import { describe, expect, test } from 'bun:test';
import {
  declareDocType,
  docTypeNames,
  glossaryDocRulesVersion,
  listPlacedTypes,
  readDocType,
} from './index';

describe('[p20] readDocType', () => {
  test.each([
    ['---\npuni-doc-type: wiki-page\ntitle: A\n---\n', { kind: 'declared', type: 'wiki-page' }],
    ['---\ntags:\n  - a\npuni-doc-type:  product \n---\n', { kind: 'declared', type: 'product' }],
    ['---\npuni-doc-type: howto\n---\n', { kind: 'unknown', value: 'howto' }],
    ['---\npuni-doc-type:\n---\n', { kind: 'unknown', value: '' }],
    ['---\ntitle: A\n---\n', { kind: 'undeclared' }],
    ['# A\n\npuni-doc-type: agents\n', { kind: 'undeclared' }],
    ['---\npuni-doc-type: agents\n', { kind: 'undeclared' }],
  ] as const)('%j declares %j', (text, declaration) => {
    expect(readDocType(text, glossaryDocRulesVersion)).toEqual(declaration);
  });

  test('a type newer than the pin is unknown', () => {
    const text = '---\npuni-doc-type: wiki-glossary\n---\n';
    expect(readDocType(text, glossaryDocRulesVersion)).toEqual({
      kind: 'declared',
      type: 'wiki-glossary',
    });
    expect(readDocType(text, glossaryDocRulesVersion - 1)).toEqual({
      kind: 'unknown',
      value: 'wiki-glossary',
    });
  });
});

test('[p20] no reader of types assumes the latest pin for a caller that leaves it out', () => {
  // `length` counts the parameters before the first with a default.
  const requiredParameters = {
    readDocType: readDocType.length,
    listPlacedTypes: listPlacedTypes.length,
  };
  expect(requiredParameters).toEqual({ readDocType: 2, listPlacedTypes: 3 });
});

describe('[p20] declareDocType', () => {
  test('opens a text without front matter with the type alone', () => {
    expect(declareDocType('# A\n', 'readme')).toBe('---\npuni-doc-type: readme\n---\n\n# A\n');
  });

  test('puts the type first in the front matter a text has', () => {
    expect(declareDocType('---\ntitle: A\n---\n\n# A\n', 'wiki-page')).toBe(
      '---\npuni-doc-type: wiki-page\ntitle: A\n---\n\n# A\n',
    );
  });

  test('leaves a text declaring a type, even one that is no type, as it is', () => {
    for (const text of ['---\npuni-doc-type: agents\n---\n', '---\npuni-doc-type: x\n---\n']) {
      expect(declareDocType(text, 'readme')).toBe(text);
    }
  });
});

describe('[p20] where each type lives', () => {
  test.each([
    ['AGENTS.md', 'system-state', ['agents']],
    ['AGENTS.md', 'system-records', ['agents']],
    ['README.md', 'system-state', ['readme']],
    ['wiki/concepts/glossary.md', 'system-state', ['wiki-page', 'wiki-glossary']],
    ['wiki/concepts/glossary.md', 'system-records', ['wiki-page']],
    ['wiki/gate.md', 'system-state', ['wiki-page']],
    ['wiki/how-to/x.mdx', 'system-state', ['wiki-page']],
    ['wiki/ops/x.md', 'system-state', []],
    ['wiki/index/index.md', 'system-state', []],
    ['docs/guide.md', 'system-state', ['product']],
    ['libs/x/README.md', 'system-state', []],
    ['libs/x/CLAUDE.md', 'system-state', []],
    ['nav/plans/2031-04-05-a.md', 'system-state', ['product']],
    ['nav/plans/2031-04-05-a.md', 'system-records', ['record']],
    ['nav/plans/deep/a.md', 'system-records', ['product']],
  ] as const)('%s of a %s repository: %j', (path, repository, types) => {
    expect(listPlacedTypes(path, repository, glossaryDocRulesVersion)).toEqual([...types]);
  });

  test('a pin older than the glossary kind places only a wiki page at its path', () => {
    const path = 'wiki/concepts/glossary.md';
    expect(listPlacedTypes(path, 'system-state', glossaryDocRulesVersion - 1)).toEqual([
      'wiki-page',
    ]);
  });

  test('the types are the closed set, in order', () => {
    expect(docTypeNames).toEqual([
      'agents',
      'readme',
      'wiki-page',
      'wiki-glossary',
      'product',
      'record',
    ]);
  });
});
