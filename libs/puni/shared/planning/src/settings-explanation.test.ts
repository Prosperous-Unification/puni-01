import { expect, test } from 'bun:test';
import { ok } from 'node:assert/strict';
import { createMemoryHost } from '@puni-monorepo/shared-testing';
import { createPlanningSettings } from './planning-settings.resource';
import { riskyLightExample } from './settings-explanation';
import { isRecord } from '@puni-monorepo/shared-checkout';
import { settingsDefinition } from './settings-report';

/** Optional members, including migrated review bars, need display metadata even if no shipped level sets them. */
function checkMembers(schema: unknown, path: string) {
  if (!isRecord(schema)) throw new Error(path + ' requires a schema');
  const fields = schema['properties'];
  if (isRecord(fields)) {
    for (const [key, field] of Object.entries(fields)) checkMembers(field, path + '.' + key);
  } else {
    expect([path, schema['title'], schema['$comment']]).toEqual([
      path,
      expect.any(String),
      expect.any(String),
    ]);
  }
}

test('[p20] every versioned settings path supplies a display unit and an effect for explain and describe', () => {
  for (const workflow of ['plan', 'build'] as const)
    checkMembers(settingsDefinition(workflow), workflow);
});

test('[p20] the documented risky light request exposes the default, effective cap and floor source', () => {
  const root = '/records';
  const git = createMemoryHost({}, { repositories: { [root]: { committed: {} } } }).services.git();
  const revision = git.readFullHead(root);
  ok('text' in revision);
  const report = createPlanningSettings({ git }).resolve({
    ...riskyLightExample,
    root,
    commit: revision.text,
  });
  expect(report).toMatchObject({
    defaults: { verification: { maxDiscretionaryRoundsBySize: { risky: 4 } } },
    strictnessSettings: { verification: { maxDiscretionaryRoundsBySize: { risky: 6 } } },
    provenance: { 'verification.maxDiscretionaryRoundsBySize.risky': 'risk floor' },
  });
});
