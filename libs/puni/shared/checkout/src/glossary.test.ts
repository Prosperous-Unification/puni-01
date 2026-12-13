import { describe, expect, test } from 'bun:test';
import { glossaryDocRulesVersion } from './doc-types';
import { glossaryMatchOf, readGlossary, termKeyOf } from './glossary';

const page = [
  '---',
  'puni-doc-type: wiki-page',
  'title: Glossary',
  'read-when: naming a shared concept',
  '---',
  '',
  '# Glossary',
  '',
  'How to use it.',
  '',
  '```md',
  '## Example',
  '```',
  '',
  '## Leaf',
  '',
  'A work item delivered whole, as [`PuniPlannedLeaf`](../../plan.ts#PuniPlannedLeaf).',
  'It merges once.',
  '',
  '- Aliases: plan leaf, Work-Item',
  '- Rejected: leaf task',
  '',
  '## Run',
  '',
  'One execution of a workflow.',
  '',
].join('\n');

describe('[p20] the glossary reader', () => {
  test('reads each ## heading as an entry with its definition, aliases and rejected wording', () => {
    const glossary = readGlossary(page, glossaryDocRulesVersion);
    expect(glossary.defects).toEqual([]);
    expect(glossary.entries).toEqual([
      {
        section: null,
        term: 'Leaf',
        anchor: 'leaf',
        line: 15,
        definition: [
          'A work item delivered whole, as [`PuniPlannedLeaf`](../../plan.ts#PuniPlannedLeaf).',
          'It merges once.',
        ],
        aliases: ['plan leaf', 'Work-Item'],
        sharedDeclarations: [],
        aliasesLine: 20,
        rejected: ['leaf task'],
        rejectedLine: 21,
      },
      {
        section: null,
        term: 'Run',
        anchor: 'run',
        line: 23,
        definition: ['One execution of a workflow.'],
        aliases: [],
        sharedDeclarations: [],
        aliasesLine: 23,
        rejected: [],
        rejectedLine: 23,
      },
    ]);
    expect([...glossary.fieldLines]).toEqual([20, 21]);
  });

  test('a lookup folds case, spaces, hyphens and underscores, and finds a term, then an alias, then rejected wording', () => {
    const glossary = readGlossary(page, glossaryDocRulesVersion);
    const leaf = { term: 'Leaf', anchor: 'leaf' };
    expect(termKeyOf('  Work_ITEM-\tlist ')).toBe('work item list');
    expect(glossaryMatchOf(glossary, 'LEAF')).toMatchObject({ kind: 'term', entry: leaf });
    expect(glossaryMatchOf(glossary, 'work item')).toMatchObject({
      kind: 'alias',
      entry: leaf,
      alias: 'Work-Item',
    });
    expect(glossaryMatchOf(glossary, 'Leaf-Task')).toMatchObject({
      kind: 'rejected',
      entry: leaf,
      wording: 'leaf task',
    });
    expect(glossaryMatchOf(glossary, 'leaves')).toEqual({ kind: 'unknown' });
    expect(glossaryMatchOf(glossary, ' - ')).toEqual({ kind: 'unknown' });
  });

  test('a page with no ## heading holds no entries and no defects', () => {
    expect(readGlossary('# Glossary\n\nNone yet.\n', glossaryDocRulesVersion)).toEqual({
      hasSections: false,
      entries: [],
      defects: [],
      fieldLines: new Set(),
    });
  });
});

describe('[p20] the glossary defects', () => {
  test.each([
    [
      'an entry with no definition',
      '## Leaf\n\n- Aliases: plan leaf\n',
      ['line 1 defines Leaf with no text'],
    ],
    [
      'an entry with only a comment in place of a definition',
      '## Leaf\n\n<!-- Add a definition. -->\n',
      ['line 1 defines Leaf with no text'],
    ],
    [
      'a heading that is not a plain term',
      '## [Leaf](x.md)\n\nText.\n',
      [
        'line 1 heads an entry with "[Leaf](x.md)", not a plain term of letters, digits, spaces, hyphens and apostrophes',
      ],
    ],
    [
      'a field listed twice',
      '## Leaf\n\nText.\n\n- Aliases: a\n- Aliases: b\n',
      ['line 6 lists the Aliases of Leaf a second time'],
    ],
    [
      'an empty name in a field',
      '## Leaf\n\nText.\n\n- Rejected: x, , y\n',
      ['line 5 lists an empty name among the Rejected of Leaf'],
    ],
    [
      'a term two entries head',
      '## Leaf\n\nText.\n\n## leaf\n\nMore.\n',
      ['line 5 heads leaf, which Leaf at line 1 already names'],
    ],
    [
      'two distinct terms sharing one wiki anchor',
      "## Don't\n\nText.\n\n## Dont\n\nMore.\n",
      ["line 5 gives Dont the anchor #dont, which Don't at line 1 already uses"],
    ],
    [
      'a term whose anchor is already used by the page title',
      '# Glossary\n\n## Glossary\n\nText.\n',
      ['line 3 gives Glossary the anchor #glossary, which a heading at line 1 already uses'],
    ],
    [
      "an alias of another entry's term",
      '## Leaf\n\nText.\n\n## Run\n\nMore.\n\n- Aliases: LEAF\n',
      ['line 9 gives Run the alias LEAF, which Leaf at line 1 already names'],
    ],
    [
      'an alias two entries give',
      '## Leaf\n\nText.\n\n- Aliases: item\n\n## Run\n\nMore.\n\n- Aliases: Item\n',
      ['line 11 gives Run the alias Item, which an alias of Leaf at line 5 already names'],
    ],
    [
      'an alias spelling its own term',
      '## Plan leaf\n\nText.\n\n- Aliases: plan-leaf\n',
      ['line 5 gives Plan leaf the alias plan-leaf, which it already names'],
    ],
    [
      'rejected wording an entry names',
      '## Leaf\n\nText.\n\n## Run\n\nMore.\n\n- Rejected: leaf\n',
      ['line 9 rejects leaf for Run, but Leaf at line 1 names it'],
    ],
    [
      'rejected wording two entries reject',
      '## Leaf\n\nText.\n\n- Rejected: job\n\n## Run\n\nMore.\n\n- Rejected: Job\n',
      ['line 11 rejects Job for Run, which Leaf at line 5 rejects as well'],
    ],
  ])('%s', (_name, text, messages) => {
    expect(
      readGlossary(text, glossaryDocRulesVersion).defects.map(({ message }) => message),
    ).toEqual(messages);
  });

  test('a fenced heading or field line is part of the definition, not an entry or a field', () => {
    const glossary = readGlossary(
      '## Leaf\n\n```md\n## Run\n- Aliases: run\n```\n',
      glossaryDocRulesVersion,
    );
    expect(glossary.defects).toEqual([]);
    expect(glossary.entries.map(({ term, aliases }) => ({ term, aliases }))).toEqual([
      { term: 'Leaf', aliases: [] },
    ]);
    expect(glossary.fieldLines.size).toBe(0);
  });

  test('commented entries and fields do not affect lookup or checks', () => {
    const glossary = readGlossary(
      '<!--\n## Draft\n\nTemporary text.\n-->\n\n## Leaf\n\nA delivered item.\n\n<!--\n- Rejected: example\n-->\n',
      glossaryDocRulesVersion,
    );
    expect(glossary.defects).toEqual([]);
    expect(glossary.entries.map(({ term, rejected }) => ({ term, rejected }))).toEqual([
      { term: 'Leaf', rejected: [] },
    ]);
  });
});

describe('[p20] the sectioned glossary reader', () => {
  const header = '---\npuni-doc-type: wiki-glossary\n---\n';
  const body =
    '## PUNI terms\n### Node\nA machine.\n- Aliases: host\n## General terms\n### Run\nOne execution.\n';

  test('ends each entry at the next section and retains page order and line numbers', () => {
    const glossary = readGlossary(header + body, glossaryDocRulesVersion);
    expect(glossary.defects).toEqual([]);
    expect(glossary.entries).toMatchObject([
      { term: 'Node', section: 'puni', line: 5, definition: ['A machine.'] },
      { term: 'Run', section: 'general', line: 9, definition: ['One execution.'] },
    ]);
  });

  test('a pin older than the kind reads a wiki-glossary as a page without sections', () => {
    const text = header + body;
    expect(readGlossary(text, glossaryDocRulesVersion)).toMatchObject({
      hasSections: true,
      defects: [],
    });
    const older = readGlossary(text, glossaryDocRulesVersion - 1);
    expect(older.hasSections).toBe(false);
    expect(older.entries.map(({ term }) => term)).toEqual(['PUNI terms', 'General terms']);
  });

  test('reads the sections and entries identically with CRLF line endings', () => {
    const text = header + body;
    expect(readGlossary(text.replaceAll('\n', '\r\n'), glossaryDocRulesVersion)).toEqual(
      readGlossary(text, glossaryDocRulesVersion),
    );
  });

  test.each([
    [body.replace('## PUNI terms\n', ''), 'places entry Node outside a glossary section'],
    [body.replace('General terms', 'PUNI terms'), 'repeats the glossary section PUNI terms'],
    [body.replace('General terms', 'PUNI terms'), 'is missing glossary section ## General terms'],
    [body.replace('PUNI terms', 'Other'), 'heads an unknown glossary section "Other"'],
    [body.replace('### Node', '#### Node'), 'at level 4; use ## for sections and ### for entries'],
    [body.replace('### Node', '###'), 'not a plain term'],
    [body.replace('A machine.', ''), 'defines Node with no text'],
    [body.replace('### Run', '### Host'), 'gives Node the alias host, which Host'],
    [body.replace('### Node', '### General terms'), 'already used by General terms'],
    [body.replace('### Run', '### PUNI terms'), 'gives PUNI terms the anchor #puni-terms'],
  ])('diagnoses a malformed heading or name in %s', (text, expected) => {
    const { defects } = readGlossary(header + text, glossaryDocRulesVersion);
    expect(defects.map(({ message }) => message).join('\n')).toContain(expected);
  });
});
