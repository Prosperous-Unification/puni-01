import { describe, expect, test } from 'bun:test';
import { ok } from 'node:assert/strict';
import { DiBag } from 'di-bag';
import { closeAfterEach, createMemoryHost } from '@puni-monorepo/shared-testing';
import {
  planningModule,
  planSettings,
  type PuniAcceptanceSettings,
} from '@puni-monorepo/shared-planning';
import { digestOfDraft, readDraftedSettings, waivedAcceptanceOf } from './index';

const hash = 'a'.repeat(64);
const draft = { goal: 'Do it.', steps: ['a', 'b'] };
const digest = digestOfDraft(draft);

test('[p20] a digest names what a draft says, not the order of its fields', () => {
  expect(digestOfDraft({ steps: ['a', 'b'], goal: 'Do it.' })).toBe(digest);
  expect(digestOfDraft({ ...draft, steps: ['b', 'a'] })).not.toBe(digest);
});

describe('[p20] the settings a document keeps', () => {
  const shipped = {
    source: 'default',
    commit: null,
    digest: hash,
    overrides: {},
    values: planSettings.defaults,
  };
  const waived = {
    ...shipped,
    source: 'nav/settings/plan/ours.json',
    commit: 'b'.repeat(40),
    values: { ...planSettings.defaults, acceptance: 'waived' as const },
  };

  test.each([
    ['shipped', shipped],
    ['with something set', { ...shipped, overrides: { leaf: { maxDays: 2 } } }],
    ['waiving', waived],
  ])('are read when %s', (_, stored) => {
    expect(readDraftedSettings(planSettings, stored)).toEqual({ settings: stored });
  });

  test.each([
    ['nothing', null, 'must be an object'],
    [
      'those of another workflow',
      { ...shipped, values: { acceptance: 'owner' } },
      'not those of plan',
    ],
    [
      'those that disagree',
      {
        ...shipped,
        values: {
          ...planSettings.defaults,
          stress: { ...planSettings.defaults.stress, minImpact: 10, ownerAt: 1 },
        },
      },
      'stress.minImpact is 10',
    ],
    ['a waiver in no commit', { ...waived, commit: null }, 'only a committed settings file'],
    ['a waiver from no file', { ...waived, source: 'default' }, 'only a committed settings file'],
    [
      'a waiver from another file',
      { ...waived, source: 'nav/settings/review/ours.json' },
      'only a committed settings file',
    ],
    ['a waiver set over', { ...waived, overrides: { a: 1 } }, 'only a committed settings file'],
    [
      'a delegation from no file',
      { ...shipped, values: { ...planSettings.defaults, autonomy: { mode: 'delegate' } } },
      "they delegate the owner's decisions, which only a committed settings file",
    ],
    [
      'a delegation set over',
      {
        ...waived,
        overrides: { a: 1 },
        values: { ...planSettings.defaults, autonomy: { mode: 'delegate' } },
      },
      "they delegate the owner's decisions, which only a committed settings file",
    ],
  ])('refuse %s', (_, stored, reason) => {
    const read = readDraftedSettings(planSettings, stored);
    expect('problem' in read ? read.problem : '').toContain(reason);
  });

  test('a waiver names its file, and lists what cannot be undone', () => {
    const { source: path, commit } = waived;
    const settings = { path, commit, digest: hash };
    expect(waivedAcceptanceOf(waived, ['D2'])).toEqual({
      kind: 'waived',
      settings,
      irreversible: ['D2'],
    });
  });

  test.each<[string, PuniAcceptanceSettings['acceptance'], string | null]>([
    ['the owner is to accept', 'owner', waived.commit],
    ['they are in no commit', 'waived', null],
  ])('nothing is waived when %s', (_, acceptance, commit) => {
    expect(waivedAcceptanceOf({ ...waived, commit, values: { acceptance } }, [])).toBeUndefined();
  });
});

describe('[p20] a versioned pin at plan startup', () => {
  const track = closeAfterEach();
  const root = '/records';
  const path = 'nav/settings/plan/default.json';
  const preset = {
    schemaVersion: 2,
    agentBudget: { askOwnerAfterCalls: 3 },
    owner: {
      finalAcceptance: 'conditional-waiver',
      decidePointsWhenAbsent: true,
      reviewDelegatedDecisionWhen: { impactAtLeastPercent: 70, confidenceBelowPercent: 70 },
    },
  };
  function active(set = '{}') {
    const committed = { [path]: JSON.stringify(preset) };
    const host = createMemoryHost({}, { repositories: { [root]: { committed } } });
    const container = track(
      DiBag.createBuilder()
        .withServices(host.services)
        .withInstalledModules([planningModule])
        .buildContainer(),
    );
    const head = container.resolve('git').readFullHead(root);
    ok('text' in head);
    return container
      .resolve('planningSettings')
      .resolve({ definition: planSettings, root, commit: head.text, set });
  }

  test.each(['{}', '{"strictness":"strict"}', '{"owner":{"finalAcceptance":"required"}}'])(
    'the drafting reader accepts the complete resolved snapshot for %s',
    (set) => {
      const pin = active(set);
      expect(readDraftedSettings(planSettings, JSON.parse(JSON.stringify(pin)))).toEqual({
        settings: pin,
      });
      expect(waivedAcceptanceOf(pin, [])).toBeUndefined();
    },
  );

  test('untrusted fields cannot turn routine delegation into an AFK waiver', () => {
    const pin = active();
    for (const change of [
      { values: { ...pin.values, acceptance: 'waived' } },
      { source: 'nav/settings/plan/../build/afk.json' },
      { commit: null },
      { presetText: '{}' },
      { digest: 'wrong' },
      { defaults: {} },
      { provenance: { arbitrary: 'preset' } },
      { strictnessSettings: { ...pin.strictnessSettings, mayMerge: true } },
      { overrides: { owner: { decidePointsWhenAbsent: true } } },
    ]) {
      expect(readDraftedSettings(planSettings, { ...pin, ...change })).toHaveProperty('problem');
    }
  });

  test('startup checks the owner call limit even when the override and saved result agree', () => {
    const pin = active('{"agentBudget":{"askOwnerAfterCalls":2}}');
    expect(readDraftedSettings(planSettings, pin)).toEqual({ settings: pin });
    const policy = pin.strictnessSettings;
    ok(policy);
    const agentBudget = { askOwnerAfterCalls: 4 };
    const stored = {
      ...pin,
      overrides: { agentBudget },
      strictnessSettings: { ...policy, agentBudget: { ...policy.agentBudget, ...agentBudget } },
    };
    const read = readDraftedSettings(planSettings, stored);
    expect('problem' in read && read.problem).toContain('agentBudget.askOwnerAfterCalls');
  });
});

// Hosted qualification range fixture.
