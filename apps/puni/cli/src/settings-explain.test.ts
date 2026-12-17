import { afterAll, expect, test } from 'bun:test';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { isRecord } from '@puni-monorepo/shared-checkout';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';
import { buildPairTemplate, plain } from './governed-pair.test-host';
import { openInProcessPuni } from './in-process.test-host';

const scratch = removeScratchDirectoriesAfterEach();
const puni = openInProcessPuni();
afterAll(() => puni.close());

const afk = 'nav/settings/plan/afk.json';
const owner = {
  finalAcceptance: 'conditional-waiver',
  decidePointsWhenAbsent: true,
  requireInterviewApproval: false,
  reviewDelegatedDecisionWhen: { impactAtLeastPercent: 70, confidenceBelowPercent: 70 },
};

type Expanded = {
  strictness: string;
  plan: Record<string, unknown>;
  build: Record<string, unknown>;
};

function members(values: Record<string, unknown>, prefix = ''): [string, unknown][] {
  return Object.entries(values).flatMap(([name, value]): [string, unknown][] =>
    isRecord(value) ? members(value, prefix + name + '.') : [[prefix + name, value]],
  );
}

test('[p20] compare migrated AFK, every level and the k9s workload through Navigator', async () => {
  const examples = (await Bun.file(
    new URL(
      '../../../../libs/puni/shared/planning/src/strictness-examples.test.json',
      import.meta.url,
    ),
  ).json()) as Expanded[];
  const presets = examples.flatMap((example) =>
    (['plan', 'build'] as const).map((workflow) => ({
      path: `nav/settings/${workflow}/${example.strictness}.json`,
      values: example[workflow],
    })),
  );
  const parent = buildPairTemplate(scratch, 6, {
    records: {
      ...Object.fromEntries(presets.map(({ path, values }) => [path, JSON.stringify(values)])),
      [afk]: JSON.stringify({
        schemaVersion: 2,
        strictness: 'standard',
        owner,
        migrationCompatibility: 'preserve-legacy',
        agentBudget: { askOwnerAfterCalls: 'unlimited', askOwnerAfterHours: 8 },
        scoring: { reuseUnchangedPoints: false },
        verification: {
          recheck: 'full-draft',
          onlyNoteNewFindingsBelowImpactPercent: 0,
          maxDiscretionaryRoundsBySize: {
            small: 'unlimited',
            normal: 'unlimited',
            risky: 'unlimited',
          },
        },
      }),
      'nav/settings/plan/default.json': JSON.stringify({
        schemaVersion: 2,
        strictness: 'standard',
        owner,
      }),
      'nav/settings/build/team.json': JSON.stringify({ schemaVersion: 2, strictness: 'standard' }),
    },
  });
  const records = join(parent, 'demo-records');
  const ref = plain(records, 'rev-parse', 'HEAD');
  writeFileSync(join(records, afk), '{}');
  plain(records, 'commit', '-qam', 'replace preset');
  async function output(...args: string[]) {
    const run = await puni.run(
      ['navigator', 'settings', 'explain', ...args, '--ref', ref],
      join(parent, 'demo'),
    );
    expect([run.code, run.stderr]).toEqual([0, '']);
    return run.stdout;
  }
  const migrated = JSON.parse(await output(afk, '--json')) as { rows: unknown[] };
  expect(migrated).toMatchObject({ recordsRevision: ref, commit: ref });
  expect(migrated.rows).toContainEqual(
    expect.objectContaining({
      path: 'agentBudget.askOwnerAfterCalls',
      value: 'unlimited',
      source: 'compatibility',
    }),
  );
  expect(await output(afk)).toContain('preserve-legacy');
  for (const { path, values } of presets) {
    const parsed = JSON.parse(await output(path, '--json')) as {
      rows: { path: string; value: unknown }[];
    };
    const expected = members(values);
    expect(Object.fromEntries(parsed.rows.map((row) => [row.path, row.value]))).toEqual(
      Object.fromEntries(expected),
    );
    const text = await output(path);
    for (const [field, value] of expected)
      expect(text).toContain(field + ' = ' + String(value) + ' (');
  }
  for (const [level, verify, workers] of [
    ['light', 2, 2],
    ['standard', 3, 4],
    ['strict', 5, 2],
  ] as const) {
    for (const target of ['plan', 'nav/settings/build/team.json']) {
      const args = [target, '--strictness', level];
      const expanded = JSON.parse(await output(...args, '--json')) as { rows: unknown[] };
      const path =
        target === 'plan' ? 'verification.maxDiscretionaryRoundsBySize.normal' : 'leaves.runAtOnce';
      expect(expanded.rows).toContainEqual(
        expect.objectContaining({ path, value: target === 'plan' ? verify : workers }),
      );
      expect(await output(...args)).toContain(path);
    }
  }
  expect(JSON.parse(await output('plan', '--compare', '--json'))).toMatchObject({
    comparison: [
      { example: { discretionaryVerify: 2, stressDiscovery: 0 } },
      { example: { discretionaryVerify: 3, stressDiscovery: 1 } },
      { example: { discretionaryVerify: 4, stressDiscovery: 1 } },
    ],
  });
  expect(
    JSON.parse(await output('plan', '--strictness', 'light', '--size', 'risky', '--json')),
  ).toMatchObject({
    rows: expect.arrayContaining([
      expect.objectContaining({
        path: 'verification.maxDiscretionaryRoundsBySize.risky',
        default: 4,
        unit: 'rounds',
        effect: 'Maximum optional verifier calls for this size',
        value: 6,
        source: 'risk floor',
      }),
    ]) as unknown,
  });
  expect(JSON.parse(await output('plan', '--settings-preset', 'quick', '--json'))).toMatchObject({
    strictness: 'legacy',
    source: 'quick',
  });
  expect(
    JSON.parse(
      await output('build', '--settings-override', '{"strictness":"light"}', '--compare', '--json'),
    ),
  ).toMatchObject({
    comparison: [{ strictness: 'light' }, { strictness: 'standard' }, { strictness: 'strict' }],
  });
  const reviewed = ['plan', '--settings-override', '{"owner":{"finalAcceptance":"required"}}'];
  expect(await output(...reviewed)).toContain('owner.finalAcceptance is required');
  expect(JSON.parse(await output(...reviewed, '--json'))).toMatchObject({
    rows: expect.arrayContaining([
      expect.objectContaining({ path: 'owner.finalAcceptance', source: 'override' }),
    ]) as unknown,
  });
  for (const workflow of ['plan', 'build']) {
    const described = await puni.run(['workflow', 'describe', workflow], join(parent, 'demo'));
    expect(described.code).toBe(0);
    expect(JSON.parse(described.stdout)).toMatchObject({
      settings: { properties: { strictness: { enum: ['light', 'standard', 'strict'] } } },
    });
  }
  const limited = ['plan', '--settings-override', '{"agentBudget":{"askOwnerAfterCalls":3}}'];
  expect(JSON.parse(await output(...limited, '--json'))).toMatchObject({
    budgetStop: { askOwnerAfterCalls: 3 },
    example: {
      requiredAttempts: 3,
      discretionaryVerify: 0,
      stressDiscovery: 0,
      requiresBudgetForExample: true,
    },
  });
  const invalid = await puni.run(
    ['navigator', 'settings', 'explain', 'plan', '--history', '{"startedAttempts":-1}'],
    join(parent, 'demo'),
  );
  expect(invalid.code).toBe(2);
  expect(invalid.stderr).toContain('startedAttempts');
  const compare = ['plan', '--compare', '--scenario', 'k9s'];
  const report = JSON.parse(await output(...compare, '--json')) as {
    comparison: { example: { discretionaryVerify: number } }[];
  };
  expect(
    report.comparison.map(
      (entry: { example: { discretionaryVerify: number } }) => entry.example.discretionaryVerify,
    ),
  ).toEqual([2, 3, 5]);
  expect(report.comparison).toMatchObject([
    { example: { findingScores: 2, modeledAttempts: 7 } },
    { example: { findingScores: 3, modeledAttempts: 10 } },
    { example: { findingScores: 5, modeledAttempts: 14 } },
  ]);
  expect(report).not.toHaveProperty('observations');
  expect(
    JSON.parse(
      await output(
        ...compare,
        '--history',
        '{"startedAttempts":19,"minutesPerCall":[4,1,3,2]}',
        '--json',
      ),
    ),
  ).toMatchObject({
    observations: { startedAttempts: 19, sampleSize: 4, medianObservedMinutesPerCall: 2.5 },
  });
  expect(await output(...compare)).toContain('7 verification');
});
