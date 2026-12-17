import { describe, expect, test } from 'bun:test';
import { deepStrictEqual, ok, throws } from 'node:assert/strict';
import { createMemoryHost } from '@puni-monorepo/shared-testing';
import {
  settingsDirectory,
  buildStrictnessDefaults,
  buildStrictnessSchema,
  planStrictnessSchema,
  planSettings,
  planStrictnessDefaults,
  PuniPlanningSettingsRefused,
  type PuniPlanningSettingsRequest,
  type PuniPlanSettings,
} from './index';
import examples from './strictness-examples.test.json';
import { createPlanningSettings } from './planning-settings.resource';

const routine = {
  finalAcceptance: 'conditional-waiver',
  decidePointsWhenAbsent: true,
  requireInterviewApproval: false,
  reviewDelegatedDecisionWhen: { impactAtLeastPercent: 70, confidenceBelowPercent: 70 },
} as const;
const policy = { schemaVersion: 2, strictness: 'standard', owner: routine };
const migration = {
  ...policy,
  migrationCompatibility: 'preserve-legacy',
  verification: {
    maxDiscretionaryRoundsBySize: { small: 'unlimited', normal: 'unlimited', risky: 'unlimited' },
  },
  agentBudget: { askOwnerAfterCalls: 'unlimited', askOwnerAfterHours: 8 },
  stressDiscovery: { runForSize: { risky: false } },
};
const defaultFile = `${settingsDirectory('plan')}default.json`;
const afkFile = 'nav/settings/plan/afk.json';

function pinned(files: Readonly<Record<string, unknown>>) {
  const root = '/records';
  const committed = Object.fromEntries(
    Object.entries(files).map(([path, value]) => [path, JSON.stringify(value)]),
  );
  const git = createMemoryHost({}, { repositories: { [root]: { committed } } }).services.git();
  const head = git.readFullHead(root);
  ok('text' in head);
  const request = { root, commit: head.text };
  const service = createPlanningSettings({ git });
  return {
    plan: (
      options: Partial<
        Omit<PuniPlanningSettingsRequest<PuniPlanSettings>, 'definition' | 'root' | 'commit'>
      > = {},
    ) => service.resolve({ ...request, definition: planSettings, ...options }),
    build: (options: Omit<Parameters<typeof service.resolveBuild>[0], 'root' | 'commit'> = {}) =>
      service.resolveBuild({ ...request, ...options }),
  };
}

describe('[p20] expanded workflow settings', () => {
  test.each(examples)(
    '$strictness plan and build resolve through their committed files',
    ({ plan, build }) => {
      const path = 'nav/settings/build/team.json';
      const at = pinned({ [defaultFile]: plan, [path]: build });
      const resolved = at.plan();
      expect(resolved.source).toBe(defaultFile);
      deepStrictEqual(resolved.strictnessSettings, plan);
      deepStrictEqual(at.build({ settings: path }).strictnessSettings, build);
    },
  );

  test('a build CLI level selects defaults before per-member committed settings and overrides', () => {
    const settings = 'nav/settings/build/team.json';
    const at = pinned({
      [settings]: { schemaVersion: 2, strictness: 'strict', leaves: { runAtOnce: 3 } },
    });
    const build = at.build({
      settings,
      strictness: 'light',
      set: '{"finalReview":{"maxDiscoveryRounds":2}}',
    });
    expect(build.defaults).toEqual(buildStrictnessDefaults('light'));
    expect(build.strictnessSettings).toEqual({
      ...build.defaults,
      leaves: { runAtOnce: 3 },
      finalReview: { maxDiscoveryRounds: 2 },
    });
    expect(build.provenance).toMatchObject({
      strictness: 'override',
      'leaves.runAtOnce': 'preset',
      'finalReview.maxDiscoveryRounds': 'override',
    });
  });

  test('the expanded schema exposes units and effects while validation names the rejected bound', () => {
    const impact = planStrictnessSchema.get('points', 'askOwnerAtImpactPercent').meta;
    expect(impact.title).toBe('whole percent');
    expect(impact.$comment).toContain('owner');
    expect(buildStrictnessSchema.get('leaves', 'runAtOnce').meta.title).toBe('workers');
    throws(
      () =>
        pinned({ [defaultFile]: policy }).plan({
          set: '{"points":{"askOwnerAtImpactPercent":120}}',
        }),
      /points\.askOwnerAtImpactPercent.*100/u,
    );
  });

  test('only absence of the live policy selects the legacy owner default', () => {
    const at = pinned({});
    expect(at.plan()).toMatchObject({
      source: 'default',
      commit: null,
      values: planSettings.defaults,
    });
    expect(at.plan().strictnessSettings).toBeUndefined();
    expect(at.plan({ strictness: 'standard' }).strictnessSettings?.owner).toEqual(
      planStrictnessDefaults('standard').owner,
    );
    throws(() => at.plan({ settings: defaultFile }), /has no file/u);
    throws(() => pinned({ [defaultFile]: { schemaVersion: 9 } }).plan(), /schemaVersion/u);
  });

  test('members remember their source across level, preset, overrides and risky floors', () => {
    const at = pinned({ [defaultFile]: { ...policy, publish: { retries: 12 } } });
    const resolved = at.plan({
      strictness: 'light',
      set: '{"verification":{"maxDiscretionaryRoundsBySize":{"normal":7,"risky":1}}}',
      size: 'risky',
    });
    expect(resolved.strictnessSettings).toMatchObject({
      strictness: 'light',
      publish: { retries: 12 },
      stressDiscovery: { runForSize: { risky: true } },
      interview: { stopAtPlanConfidencePercent: 90 },
      verification: {
        maxDiscretionaryRoundsBySize: { small: 1, normal: 7, risky: 6 },
        recheck: 'full-draft',
      },
      scoring: { reuseUnchangedPoints: false },
    });
    expect(resolved.provenance).toMatchObject({
      strictness: 'override',
      'owner.finalAcceptance': 'preset',
      'publish.retries': 'preset',
      'verification.maxDiscretionaryRoundsBySize.small': 'default',
      'verification.maxDiscretionaryRoundsBySize.normal': 'override',
      'verification.maxDiscretionaryRoundsBySize.risky': 'risk floor',
      'interview.stopAtPlanConfidencePercent': 'risk floor',
    });
    expect(resolved.defaults).toEqual(planStrictnessDefaults('light'));
  });
});

describe('[p30] committed authority', () => {
  test('standard delegates routine points and strict reserves substantive points and final acceptance', () => {
    const at = pinned({ [defaultFile]: policy });
    expect(at.plan().strictnessSettings?.owner).toEqual(routine);
    expect(at.plan({ set: '{"strictness":"strict"}' }).strictnessSettings).toMatchObject({
      strictness: 'strict',
      owner: planStrictnessDefaults('strict').owner,
      points: { settle: 'owner' },
    });
    const owned = pinned({ [defaultFile]: { schemaVersion: 2, strictness: 'strict' } });
    expect(owned.plan({ strictness: 'light' }).strictnessSettings).toMatchObject({
      strictness: 'light',
      owner: planStrictnessDefaults('strict').owner,
      points: { settle: 'owner' },
    });
  });

  test('runtime may require final review, reserve decisions, add interview approval or widen review bars', () => {
    const at = pinned({ [defaultFile]: policy });
    for (const owner of [
      { finalAcceptance: 'required' },
      { decidePointsWhenAbsent: false },
      { requireInterviewApproval: true },
      { reviewDelegatedDecisionWhen: { impactAtLeastPercent: 55, confidenceBelowPercent: 90 } },
    ]) {
      expect(at.plan({ set: JSON.stringify({ owner }) }).strictnessSettings?.owner).toMatchObject(
        owner,
      );
    }
  });

  test.each([
    { owner: { finalAcceptance: 'conditional-waiver' } },
    { owner: { decidePointsWhenAbsent: true } },
    { owner: { requireInterviewApproval: false } },
    { owner: { reviewDelegatedDecisionWhen: { impactAtLeastPercent: 71 } } },
    { owner: { reviewDelegatedDecisionWhen: { confidenceBelowPercent: 69 } } },
    { points: { autoChooseAtConfidencePercent: 69 } },
    { points: { askOwnerAtImpactPercent: 71 } },
    { points: { onlyNoteConfidenceBelowPercent: 80 } },
    { points: { onlyNoteImpactBelowPercent: 40 } },
  ])('an override cannot weaken a committed checkpoint %j', (override) => {
    const at = pinned({
      [defaultFile]: { ...policy, owner: { ...routine, requireInterviewApproval: true } },
    });
    throws(() => at.plan({ set: JSON.stringify(override) }), /settings-override/u);
  });

  test('a legacy point reservation survives both a raw edit and a lighter level selection', () => {
    const at = pinned({
      [defaultFile]: { stress: { resolve: 'owner', ownerAt: 50, minImpact: 10 } },
    });
    throws(() => at.plan({ set: '{"stress":{"resolve":"mixed"}}' }), /stress\.resolve/u);
    throws(() => at.plan({ set: '{"stress":{"ownerAt":60}}' }), /stress\.ownerAt/u);
    expect(at.plan({ strictness: 'light' }).strictnessSettings?.points).toMatchObject({
      settle: 'owner',
      askOwnerAtImpactPercent: 50,
      onlyNoteImpactBelowPercent: 10,
    });
    throws(() => at.plan({ set: '{"stress":{"minConfidence":90}}' }), /stress\.minConfidence/u);
    const migrated = pinned({
      [afkFile]: { ...migration, points: { askOwnerAtImpactPercent: 50 } },
    });
    expect(
      migrated.plan({ settings: afkFile, strictness: 'light' }).strictnessSettings?.points
        .askOwnerAtImpactPercent,
    ).toBe(50);
  });

  test('explicit levels retain the authority of both legacy formats and activate finite risky limits', () => {
    for (const preset of [
      migration,
      {
        acceptance: 'waived',
        autonomy: { mode: 'delegate', accept: { ownerAt: 70, agentFrom: 70 } },
      },
    ]) {
      const at = pinned({ [afkFile]: preset });
      const compat = at.plan({ settings: afkFile, size: 'risky' });
      expect(compat.values.acceptance).toBe('waived');
      if ('migrationCompatibility' in preset) {
        expect(compat.strictnessSettings?.stressDiscovery.runForSize.risky).toBe(false);
        expect(compat.values.autonomy?.budget?.hours).toBe(8);
      }
      const selected = at.plan({ settings: afkFile, strictness: 'light', size: 'risky' });
      expect(selected.strictnessSettings).toMatchObject({
        owner: routine,
        agentBudget: { askOwnerAfterCalls: 14 },
        verification: { maxDiscretionaryRoundsBySize: { risky: 6 } },
      });
      expect(selected.strictnessSettings?.migrationCompatibility).toBeUndefined();
      expect(
        at.plan({ settings: afkFile, strictness: 'strict' }).strictnessSettings?.owner
          .finalAcceptance,
      ).toBe('required');
      throws(
        () => at.plan({ settings: afkFile, strictness: 'light', set: '{"publish":{"retries":2}}' }),
        /AFK/u,
      );
    }
  });

  test.each([
    { ...migration, agentBudget: { askOwnerAfterCalls: 'unlimited', askOwnerAfterHours: 1 } },
    { autonomy: { mode: 'delegate', budget: { hours: 1 } } },
  ])('selecting a new level retains a shorter committed owner budget', (preset) => {
    const settings = pinned({ [afkFile]: preset });
    const request = { settings: afkFile, strictness: 'strict' } as const;
    const selected = settings.plan(request);
    expect(selected.strictnessSettings?.agentBudget).toEqual({
      askOwnerAfterHours: 1,
      askOwnerAfterCalls: planStrictnessDefaults('strict').agentBudget.askOwnerAfterCalls,
    });
    expect(selected.provenance?.['agentBudget.askOwnerAfterHours']).toBe('compatibility');
    throws(
      () => settings.plan({ ...request, set: '{"agentBudget":{"askOwnerAfterHours":2}}' }),
      /agentBudget\.askOwnerAfterHours/u,
    );
  });
});

describe('[p30] versioned field validation', () => {
  test.each([
    [{ schemaVersion: 3 }, 'schemaVersion'],
    [{ strictness: 'unknown' }, 'strictness'],
    [{ points: { onlyNoteImpactBelowPercent: 99 } }, 'points.onlyNoteImpactBelowPercent'],
    [{ points: { autoChooseAtConfidencePercent: 0.8 } }, 'points.autoChooseAtConfidencePercent'],
    [
      { owner: { reviewDelegatedDecisionWhen: { typo: 70 } } },
      'owner.reviewDelegatedDecisionWhen.typo',
    ],
    [{ verification: { maxDiscretionaryRoundsBySize: { large: 1 } } }, 'large'],
    [{ agentProfiles: { proof: 'custom' } }, 'agentProfiles.proof'],
    [{ agentBudget: { askOwnerAfterCalls: 'unlimited' } }, 'agentBudget.askOwnerAfterCalls'],
    [
      { verification: { maxDiscretionaryRoundsBySize: { risky: 'unlimited' } } },
      'verification.maxDiscretionaryRoundsBySize.risky',
    ],
    [{ migrationCompatibility: 'preserve-legacy' }, 'migrationCompatibility'],
    [{ owner: { reviewDelegatedDecisionWhen: null } }, 'owner.reviewDelegatedDecisionWhen'],
  ] as const)('a bad preset names its path %j', (overlay, field) => {
    throws(
      () => pinned({ [defaultFile]: { ...policy, ...overlay } }).plan(),
      new RegExp(field.replaceAll('.', '\\.'), 'u'),
    );
  });

  test('compatibility markers require a committed versioned migration', () => {
    throws(
      () =>
        pinned({ [afkFile]: { migrationCompatibility: 'preserve-legacy' } }).plan({
          settings: afkFile,
        }),
      /migrationCompatibility/u,
    );
    throws(
      () =>
        pinned({ [defaultFile]: policy }).plan({
          set: '{"migrationCompatibility":"preserve-legacy"}',
        }),
      /migrationCompatibility/u,
    );
  });

  test("a migrated interview retains the legacy workflow's personal approval", () => {
    const owner = { ...routine, requireInterviewApproval: true };
    const at = pinned({ [afkFile]: { ...migration, owner } });
    expect(at.plan({ settings: afkFile }).values.together).toBe(true);
    const incompatible = { ...migration, owner: { requireInterviewApproval: true } };
    throws(
      () => pinned({ [afkFile]: incompatible }).plan({ settings: afkFile }),
      /owner\.requireInterviewApproval/u,
    );
  });

  test('invalid CLI choices, malformed build paths and foreign workflow fields fail closed', () => {
    const at = pinned({});
    throws(() => at.plan({ set: '{"strictness":"strong"}' }), /strictness/u);
    throws(
      () => at.plan({ strictness: 'strict', set: '{"strictness":"light"}' }),
      /one strictness/u,
    );
    throws(() => at.build({ settings: defaultFile }), PuniPlanningSettingsRefused);
    throws(() => at.build({ set: '{"owner":{"mayMerge":true}}' }), /owner/u);
    throws(() => at.build({ set: '{"leaves":{"runAtOnce":0}}' }), /leaves.runAtOnce/u);
  });
});
