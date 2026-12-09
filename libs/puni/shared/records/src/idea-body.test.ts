import { describe, expect, test } from 'bun:test';
import { judgeIdeaBody } from './idea-body';
import { ideaRulesVersion, requiredKeysAt } from './records-schema';

const whole =
  '# Run on NixOS\n\n## Idea\n\nInstall the nodes with nixos-anywhere.\n\n## Why not now\n\nConverges are rare.\n\n## When it is a go\n\n- Nodes are rebuilt weekly.\n';

describe('[p20] judgeIdeaBody', () => {
  test('an idea that says what it is, why not now and when it is a go has no problem', () => {
    expect(judgeIdeaBody(whole)).toEqual([]);
    expect(judgeIdeaBody(whole.replaceAll('\n', '\r\n'))).toEqual([]);
  });

  test('the body a new idea starts with names every empty section', () => {
    expect(
      judgeIdeaBody('# Run on NixOS\n\n## Idea\n\n## Why not now\n\n## When it is a go\n'),
    ).toEqual([
      'has an empty "## Idea" section',
      'has an empty "## Why not now" section',
      'has an empty "## When it is a go" section',
    ]);
  });

  test('a heading with trailing spaces or closing hashes, or indented, still names its section', () => {
    expect(
      judgeIdeaBody(
        '## Idea  \n\nOne.\n\n ## Why not now ##\n\nTwo.\n\n## When it is a go\n\nThree.\n',
      ),
    ).toEqual([]);
  });

  test('a deeper heading or a title belongs to its section, and text after it counts', () => {
    expect(
      judgeIdeaBody(
        '## Idea\n\n# Aside\n\nText.\n\n## Why not now\n\n### Detail\n\nLater.\n\n## When it is a go\n\nSoon.\n',
      ),
    ).toEqual([]);
  });

  test('a section of only a heading, a comment or invisible space is empty', () => {
    expect(
      judgeIdeaBody(
        '## Idea\n\n### Detail\n\n## Why not now\n\n<!-- todo -->\n\n## When it is a go\n\n​\n',
      ),
    ).toEqual([
      'has an empty "## Idea" section',
      'has an empty "## Why not now" section',
      'has an empty "## When it is a go" section',
    ]);
  });

  test('sections inside fenced code are no sections', () => {
    expect(
      judgeIdeaBody('## Idea\n\n```md\n## Why not now\n\nx\n\n## When it is a go\n\ny\n```\n'),
    ).toEqual(['has no "## Why not now" section', 'has no "## When it is a go" section']);
  });

  test('sections out of order are named', () => {
    expect(
      judgeIdeaBody('## Why not now\n\nTwo.\n\n## Idea\n\nOne.\n\n## When it is a go\n\nThree.\n'),
    ).toEqual([
      'has "## Why not now" out of order; the sections go Idea, Why not now, When it is a go',
    ]);
  });
});

describe('[p20] the kind a record needs, by rules version', () => {
  test('offers idea only from the rules version ideas arrive at', () => {
    expect(requiredKeysAt(ideaRulesVersion - 1)['kind']).not.toContain('idea');
    expect(requiredKeysAt(ideaRulesVersion)['kind']).toContain('nav/ideas → idea');
  });
});
