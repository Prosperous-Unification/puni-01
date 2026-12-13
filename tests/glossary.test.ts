import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { latestRulesVersion } from '@puni-monorepo/burokrat-check';
import {
  glossaryMatchOf,
  glossaryPath,
  readGlossary,
  readMarkdown,
} from '@puni-monorepo/shared-checkout';

const root = new URL('../', import.meta.url).pathname;

describe('[p20] the glossary of this repository', () => {
  const glossary = readGlossary(readFileSync(join(root, glossaryPath), 'utf8'), latestRulesVersion);

  test('keeps the established anchors and aliases in the inventory', () => {
    expect(glossary.defects).toEqual([]);
    const anchors = glossary.entries.map(({ anchor }) => anchor);
    const established =
      `acceptance agent-profile agent-round agent-ticket bug-proof build build-report
      converge disposable-worktree finding gate leaf node-inventory node-type partition
      plan point point-relation principle profile-hint puni-managed-from record record-name record-status repository-pair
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

  test('its general terms are the ordinary words its criterion names, and every other term is a PUNI term', () => {
    const general = glossary.entries.filter(({ section }) => section === 'general');
    expect(general.map(({ term }) => term)).toEqual([
      'Finding',
      'Gate',
      'Run',
      'Step',
      'Task',
      'Workflow',
    ]);
  });

  test('grounds every term in its defining source and links only within the inventory or source tree', () => {
    // No TypeScript symbol defines these concepts.
    const definingFiles: Readonly<Record<string, string>> = {
      Gate: '../../package.json',
      Guard: '../../infra/ansible/roles/guard/files/puni-guard.bash',
    };
    for (const { term, definition } of glossary.entries) {
      const { links } = readMarkdown(definition.join('\n'), {
        frontMatter: 'prose',
        comments: 'skip',
      });
      const destinations = links.map(({ destination }) => destination);
      const definingFile = definingFiles[term];
      const publicSymbol = /^\.\.\/\.\.\/libs\/(?:[\w-]+\/)+[\w.-]+\.ts#[\w$]+$/u;
      expect(
        definingFile === undefined
          ? destinations.some((target) => publicSymbol.test(target))
          : destinations.includes(definingFile),
        term,
      ).toBe(true);
      for (const target of destinations) {
        if (!target.startsWith('#') && target !== definingFile) {
          expect(target, term).toMatch(publicSymbol);
        }
      }
    }
  });
});
