import { describe, expect, test } from 'bun:test';
import { judgeIdeaBody } from './idea-body';

const whole =
  '# Run on NixOS\n\n## Idea\n\nInstall the nodes with nixos-anywhere.\n\n## Why not now\n\nConverges are rare.\n\n## When it is a go\n\n- Nodes are rebuilt weekly.\n';

describe('[p20] judgeIdeaBody', () => {
  test('an idea that says what it is, why not now and when it is a go has no problem', () => {
    expect(judgeIdeaBody(whole)).toEqual([]);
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

  test('a missing section is named, and a deeper heading belongs to its section', () => {
    expect(
      judgeIdeaBody(
        '## Idea\n\n### Detail\n\nText.\n\n## Why not now\n\nLater.\n\n## Go when\n\nSoon.\n',
      ),
    ).toEqual(['has no "## When it is a go" section']);
  });
});
