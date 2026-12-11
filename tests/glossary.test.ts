import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  glossaryMatchOf,
  glossaryPath,
  readGlossary,
  readMarkdown,
} from '@puni-monorepo/shared-checkout';

const root = new URL('../', import.meta.url).pathname;

describe('[p20] the glossary of this repository', () => {
  const glossary = readGlossary(readFileSync(join(root, glossaryPath), 'utf8'));

  test('keeps the established anchors and aliases in the inventory', () => {
    expect(glossary.defects).toEqual([]);
    const anchors = glossary.entries.map(({ anchor }) => anchor);
    const established =
      `acceptance agent-profile agent-round agent-ticket bug-proof build build-report
      converge disposable-worktree finding gate leaf live-apply-release node-inventory node-type partition
      plan point point-relation principle profile-hint record record-name record-status repository-pair
      review review-template rule rules-version run run-sandbox stress-test supersession task-attempt
      test-stamp verify-case wiki-map work-item workflow workflow-task`.split(/\s+/u);
    for (const anchor of established) expect(anchors).toContain(anchor);
    for (const [alias, term] of [
      ['plan leaf', 'Leaf'],
      ['decision point', 'Point'],
      ['workflow run', 'Run'],
      ['rules pin', 'Rules Version'],
      ['ADR', 'Decision Record'],
    ] as const) {
      expect(glossaryMatchOf(glossary, alias)).toMatchObject({ kind: 'alias', entry: { term } });
    }
    for (const anchor of ['assessment', 'disposition', 'idea', 'research', 'task', 'step']) {
      expect(anchors).toContain(anchor);
    }
  });

  test('grounds every term in a public source and links only within the inventory or source tree', () => {
    for (const { term, definition } of glossary.entries) {
      const { links } = readMarkdown(definition.join('\n'), {
        frontMatter: 'prose',
        comments: 'skip',
      });
      const destinations = links.map(({ destination }) => destination);
      const publicSymbol = /^\.\.\/\.\.\/libs\/(?:[\w-]+\/)+[\w.-]+\.ts#[\w$]+$/u;
      expect(
        destinations.some((target) => publicSymbol.test(target)),
        term,
      ).toBe(true);
      for (const target of destinations) {
        if (!target.startsWith('#')) expect(target, term).toMatch(publicSymbol);
      }
    }
  });
});
