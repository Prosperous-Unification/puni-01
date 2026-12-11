import { describe, expect, test } from 'bun:test';
import { checkoutModule, glossaryPath } from '@puni-monorepo/shared-checkout';
import { closeAfterEach, createMemoryHost } from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import { recordsModule } from './module';

const track = closeAfterEach();

function openTemplates() {
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([checkoutModule, recordsModule])
      .withServices(createMemoryHost({ '/r/README.md': '# r\n' }).services)
      .buildContainer(),
  );
  return container.resolve('reviewTemplates');
}

const namingOf = (criteria: readonly { readonly id: string; readonly guidance?: string }[]) =>
  criteria.find(({ id }) => id === 'naming')?.guidance ?? '';

describe('[p20] the bundled code-quality template', () => {
  test('its latest version, 3, reads names and pages against the glossary where one is kept', () => {
    const templates = openTemplates();
    const latest = templates.load('/r', 'code-quality');
    expect(latest.version).toBe('3');
    expect(latest.criteria.map(({ id }) => id)).toEqual([
      'correctness',
      'maintainability',
      'verification',
      'comments',
      'naming',
    ]);
    const naming = namingOf(latest.criteria);
    expect(naming).toContain(`Where the repository keeps a glossary (${glossaryPath}`);
    expect(naming).toContain('`puni burokrat wiki glossary <term>`');
    for (const fault of [
      'a synonym standing for a term or its aliases',
      'a term used in a meaning other than its entry gives',
      'a new shared concept with no entry',
      'an entry the change makes untrue without updating it',
    ]) {
      expect(naming).toContain(fault);
    }
  });

  test('versions 1 and 2 still resolve unchanged, without the glossary', () => {
    const templates = openTemplates();
    expect(templates.list('/r').filter(({ id }) => id === 'code-quality')).toEqual([
      { id: 'code-quality', version: '1' },
      { id: 'code-quality', version: '2' },
      { id: 'code-quality', version: '3' },
    ]);
    const first = templates.load('/r', 'code-quality', '1');
    const second = templates.load('/r', 'code-quality', '2');
    const latest = templates.load('/r', 'code-quality', '3');
    expect(first.criteria.map(({ id }) => id)).toEqual([
      'correctness',
      'maintainability',
      'verification',
      'comments',
    ]);
    expect(second.criteria.slice(0, 4)).toEqual([...first.criteria]);
    expect(namingOf(second.criteria)).not.toContain('glossary');
    expect(namingOf(latest.criteria).startsWith(namingOf(second.criteria))).toBe(true);
  });
});
