import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { latestRulesVersion } from '@puni-monorepo/burokrat-check';
import {
  glossaryPath,
  type PuniGlossarySection,
  readGlossary,
  readMarkdown,
  wholeDefinitionOf,
} from '@puni-monorepo/shared-checkout';

const root = new URL('../', import.meta.url).pathname;

describe('[p20] the glossary of this repository', () => {
  const glossary = readGlossary(readFileSync(join(root, glossaryPath), 'utf8'), latestRulesVersion);

  test('holds exactly the delivered terms of each section, and their aliases', () => {
    expect(glossary.defects).toEqual([]);
    const anchorsOf = (wanted: PuniGlossarySection) =>
      glossary.entries.filter(({ section }) => section === wanted).map(({ anchor }) => anchor);
    expect(anchorsOf('puni')).toEqual(
      `acceptance agent-profile agent-round agent-ticket assessment assessment-review bug-proof build
      build-report converge decision-record disposable-worktree disposition guard idea leaf
      node-inventory node-type partition plan point point-relation principle probe profile-hint
      puni-managed-from record record-name record-status repository-pair research review
      review-template route-hook router rule rules-version run-sandbox service-lease service-target
      shared-test-service stress-test supersession task-attempt test-stamp test-vm verify-case
      wiki-map work-item workflow-task`.split(/\s+/u),
    );
    expect(anchorsOf('general')).toEqual(['finding', 'gate', 'run', 'step', 'task', 'workflow']);
    expect(
      Object.fromEntries(
        glossary.entries.flatMap(({ term, aliases }) => aliases.map((alias) => [alias, term])),
      ),
    ).toEqual({
      ADR: 'Decision Record',
      'WBS step': 'Step',
      'architecture decision record': 'Decision Record',
      'decision point': 'Point',
      'discovery run': 'Run',
      'plan leaf': 'Leaf',
      'prompt route hook': 'Route Hook',
      'puni skill': 'Router',
      puniManagedFrom: 'Puni Managed From',
      'rules pin': 'Rules Version',
      'workflow run': 'Run',
    });
  });

  test('grounds every term in its defining source and links only within the inventory or source tree', () => {
    // No TypeScript symbol defines these concepts.
    const definingFiles: Readonly<Record<string, string>> = {
      Gate: '../../package.json',
      Guard: '../../infra/ansible/roles/guard/files/puni-guard.bash',
      Router: '../../libs/puni/burokrat/skills/src/bundled/puni/SKILL.md#routing-protocol',
    };
    for (const entry of glossary.entries) {
      const { term } = entry;
      const { links } = readMarkdown(wholeDefinitionOf(entry).join('\n'), {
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
