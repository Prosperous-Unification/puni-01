import { beforeAll, describe, expect, test } from 'bun:test';
import { deepStrictEqual, ok, throws } from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  closeAfterEach,
  createMemoryHost,
  nodeHostModule,
  removeScratchDirectoriesAfterAll,
  runGit,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import {
  planningModule,
  planSettings,
  publishRetriesLimit,
  PuniPlanningSettingsRefused,
  type PuniPlanningSettingsRequest,
  PuniPlanningSettingsUnreadable,
  type PuniAcceptanceSettings,
} from './index';
import { createPlanningSettings } from './planning-settings.resource';
import type strictnessExamples from './strictness-examples.test.json';

const scratch = removeScratchDirectoriesAfterAll();
const track = closeAfterEach();
const open = () =>
  DiBag.createBuilder().withInstalledModules([nodeHostModule, planningModule]).buildContainer();
let root = '';
let commit = '';

const committed = {
  'plan/team.json': '{"leaf":{"maxDays":4},"stress":{"rounds":3,"minImpact":40}}',
  'plan/typo.json': '{"stress":{"rouds":1}}',
  'plan/waived.json': '{"acceptance":"waived","stress":{"enabled":false}}',
  'plan/edited.json': '{}',
  'plan/lean.json': '{"stress":{"rounds":1,"minImpact":50,"minConfidence":50}}',
  'plan/shares.json': '{"stress":{"rounds":1,"minImpact":5,"minConfidence":0.5}}',
  'plan/delegated.json': '{"autonomy":{"mode":"delegate","budget":{"hours":8}}}',
  'plan/both.json': '{"acceptance":"waived","autonomy":{"mode":"delegate"}}',
  'plan/inert.json': '{"autonomy":{"mode":"delegate","accept":{"ownerAt":70,"agentFrom":70}}}',
  'plan/afk.json':
    '{"acceptance":"waived","autonomy":{"mode":"delegate","accept":{"ownerAt":70,"agentFrom":70}}}',
  'plan/together.json':
    '{"acceptance":"waived","autonomy":{"mode":"delegate","accept":{"ownerAt":70,"agentFrom":60}},"together":true}',
  'plan/together-owned.json': '{"together":true}',
  'plan/together-unbarred.json':
    '{"acceptance":"waived","autonomy":{"mode":"delegate"},"together":true}',
  'plan/limits.json': '{"review":{"lowImpactPointsAfter":1,"lowImpactBelow":50,"maxReviews":2}}',
  'plan/text.json': 'not json',
  'plan/list.json': '[]',
};
const write = (name: string, text: string) => {
  writeRepositoryFile(root, `nav/settings/${name}`, text);
};

beforeAll(async () => {
  root = scratch.createDirectory('planning-');
  for (const [name, text] of Object.entries(committed)) write(name, text);
  runGit(root, ['init', '-q']);
  runGit(root, ['add', 'nav']);
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false'];
  runGit(root, [...identity, 'commit', '-q', '-m', 'settings']);
  const host = open();
  const head = host.resolve('processRunner').run(['git', 'rev-parse', 'HEAD'], { cwd: root });
  await host.close();
  ok(head.kind === 'exited' && head.exitCode === 0);
  commit = head.stdout.trim();
  write('plan/uncommitted.json', '{"acceptance":"waived"}');
  write('plan/edited.json', '{"acceptance":"waived"}');
});

type Asked<Values extends PuniAcceptanceSettings> = Omit<
  PuniPlanningSettingsRequest<Values>,
  'root' | 'commit'
> & {
  readonly commit?: string;
};

function resolve<Values extends PuniAcceptanceSettings>(asked: Asked<Values>) {
  return track(open())
    .resolve('planningSettings')
    .resolve({ root, commit, ...asked });
}

function refuses<Values extends PuniAcceptanceSettings>(
  asked: Asked<Values>,
  message: RegExp,
): void {
  throws(
    () => resolve(asked),
    (thrown) => {
      ok(thrown instanceof PuniPlanningSettingsRefused);
      expect(thrown.message).toMatch(message);
      return true;
    },
  );
}

describe('[p20] precedence', () => {
  test('committed default policy delegates routine decisions', async () => {
    const records = '/records';
    const path = 'nav/settings/plan/default.json';
    const owner = {
      finalAcceptance: 'conditional-waiver',
      decidePointsWhenAbsent: true,
      reviewDelegatedDecisionWhen: { impactAtLeastPercent: 70, confidenceBelowPercent: 70 },
    };
    const agentBudget = { askOwnerAfterCalls: 3, askOwnerAfterHours: 1 };
    const files: Record<string, string> = {
      [path]: JSON.stringify({ schemaVersion: 2, owner, agentBudget }),
    };
    const levels = ['light', 'standard', 'strict'];
    for (const strictness of levels) {
      const preset = { schemaVersion: 2, strictness };
      files[`nav/settings/build/${strictness}.json`] = JSON.stringify(preset);
      files[`nav/settings/plan/${strictness}.json`] = JSON.stringify(
        strictness === 'strict' ? preset : { ...preset, owner },
      );
    }
    const git = createMemoryHost(
      {},
      { repositories: { [records]: { committed: files } } },
    ).services.git();
    const head = git.readFullHead(records);
    ok('text' in head);
    const settings = createPlanningSettings({ git });
    const request = { definition: planSettings, root: records, commit: head.text };

    expect(settings.resolve(request)).toMatchObject({
      source: path,
      strictnessSettings: { strictness: 'standard', owner, agentBudget },
    });
    expect(settings.resolve({ ...request, strictness: 'strict' })).toMatchObject({
      values: { acceptance: 'owner' },
      strictnessSettings: {
        owner: { finalAcceptance: 'required', decidePointsWhenAbsent: false },
        points: { settle: 'owner' },
        agentBudget,
      },
    });
    for (const [field, limit] of Object.entries(agentBudget)) {
      const set = JSON.stringify({ agentBudget: { [field]: limit + 1 } });
      throws(
        () => settings.resolve({ ...request, set }),
        new RegExp(`agentBudget\\.${field}`, 'u'),
      );
    }
    const tighter = { askOwnerAfterCalls: 2, askOwnerAfterHours: 0.5 };
    const set = JSON.stringify({ agentBudget: tighter });
    expect(settings.resolve({ ...request, set }).strictnessSettings?.agentBudget).toEqual(tighter);
    throws(
      () => settings.resolve({ ...request, settings: 'nav/settings/plan/../build/light.json' }),
      PuniPlanningSettingsRefused,
    );
    throws(
      () => settings.resolveBuild({ ...request, settings: path }),
      PuniPlanningSettingsRefused,
    );

    const fixture = Bun.file(new URL('./strictness-examples.test.json', import.meta.url));
    const examples = (await fixture.json()) as typeof strictnessExamples;
    deepStrictEqual(examples.map(({ strictness }) => strictness).sort(), levels);
    for (const { strictness, plan, build } of examples) {
      const planFile = `nav/settings/plan/${strictness}.json`;
      const buildFile = `nav/settings/build/${strictness}.json`;
      deepStrictEqual(
        settings.resolve({ ...request, settings: planFile }).strictnessSettings,
        plan,
      );
      deepStrictEqual(
        settings.resolveBuild({ ...request, settings: buildFile }).strictnessSettings,
        build,
      );
    }
  });

  test('the defaults stand alone, and pass their own rules', () => {
    const { source, commit: at, overrides, values } = resolve({ definition: planSettings });
    expect(values).toEqual(planSettings.defaults);
    expect([source, at, overrides, values.acceptance]).toEqual(['default', null, {}, 'owner']);
  });

  test('set beats the file, the file beats the defaults, and objects merge', () => {
    const settings = 'nav/settings/plan/team.json';
    const overrides = { stress: { rounds: 2 } };
    const set = JSON.stringify(overrides);
    const { defaults } = planSettings;
    expect(resolve({ definition: planSettings, settings, set })).toEqual({
      source: settings,
      commit,
      digest: createHash('sha256').update(committed['plan/team.json']).digest('hex'),
      overrides,
      values: {
        ...defaults,
        leaf: { maxDays: 4 },
        stress: { ...defaults.stress, rounds: 2, minImpact: 40 },
      },
    });
  });

  test('a lean file makes changes once and notes small or unsure points', () => {
    const settings = 'nav/settings/plan/lean.json';
    const { stress } = resolve({ definition: planSettings, settings }).values;
    expect(stress).toMatchObject({ rounds: 1, minImpact: 50, minConfidence: 50, ownerAt: 70 });
    expect(resolve({ definition: planSettings }).values.stress.minConfidence).toBeUndefined();
    refuses({ definition: planSettings, set: '{"stress":{"minConfidence":150}}' }, /minConfidence/);
    refuses({ definition: planSettings, set: '{"stress":{"minConfidence":0.5}}' }, /minConfidence/);
  });

  test('a file that gives a confidence as a share from 0 to 1 is refused, naming the key', () => {
    const settings = 'nav/settings/plan/shares.json';
    refuses({ definition: planSettings, settings }, /stress\.minConfidence must be an integer/u);
  });

  test('a file sets the review limits, each checked and named when it is out of range', () => {
    const settings = 'nav/settings/plan/limits.json';
    expect(resolve({ definition: planSettings, settings }).values.review).toEqual({
      lowImpactPointsAfter: 1,
      lowImpactBelow: 50,
      maxReviews: 2,
    });
    expect(resolve({ definition: planSettings }).values.review).toBeUndefined();
    const bad = [
      ['lowImpactPointsAfter', 0],
      ['lowImpactPointsAfter', 1.5],
      ['lowImpactBelow', -1],
      ['lowImpactBelow', 101],
      ['lowImpactBelow', 0.8],
      ['maxReviews', 0],
    ] as const;
    for (const [key, value] of bad) {
      const set = JSON.stringify({ review: { [key]: value } });
      refuses({ definition: planSettings, set }, new RegExp(`review\\.${key}`, 'u'));
    }
  });

  test('quick makes changes once and keeps acceptance', () => {
    const plan = resolve({ definition: planSettings, settings: 'quick' });
    expect([plan.source, plan.commit, plan.values.acceptance]).toEqual(['quick', null, 'owner']);
    expect(plan.values.stress).toEqual({ ...planSettings.defaults.stress, rounds: 1 });
    expect(plan.digest).not.toBe(resolve({ definition: planSettings }).digest);
  });
});

describe('[p30] refused settings', () => {
  test.each(['{"extra":1}', '{"stress":{"extra":1}}', '{"__proto__":{"extra":1}}'])(
    'an unknown key in set: %s',
    (set) => {
      refuses({ definition: planSettings, set }, /(?:extra|__proto__).* must be removed/u);
    },
  );

  test('more publish retries than the closing publish task bounds its loop by', () => {
    const at = (retries: number) => JSON.stringify({ publish: { retries } });
    expect(
      resolve({ definition: planSettings, set: at(publishRetriesLimit) }).values.publish,
    ).toEqual({ retries: publishRetriesLimit });
    refuses({ definition: planSettings, set: at(publishRetriesLimit + 1) }, /publish\.retries/u);
  });

  test('an unknown key in the file', () => {
    const settings = 'nav/settings/plan/typo.json';
    refuses({ definition: planSettings, settings }, /stress\.rouds must be removed/u);
  });

  test('fields of plan that contradict', () => {
    const set = '{"stress":{"minImpact":80}}';
    refuses({ definition: planSettings, set }, /minImpact is 80, above stress\.ownerAt/u);
  });

  test.each([
    '{"stress":{"ownerAt":101}}',
    '{"stress":{"minImpact":-1}}',
    '{"stress":{"agentFrom":0.7}}',
    '{"ask":{"confidence":0.8}}',
    '{"stress":null}',
  ])('a value outside its type: %s', (set) => {
    refuses({ definition: planSettings, set }, /(?:stress|ask).* must be/u);
  });

  test.each(['{', '[]', 'null'])('a set that is no JSON object: %s', (set) => {
    refuses({ definition: planSettings, set }, /the input settings-override is not/u);
  });

  test.each(['text', 'list'])('a file that is no JSON object: %s', (name) => {
    const settings = `nav/settings/plan/${name}.json`;
    refuses({ definition: planSettings, settings }, /\.json is not/u);
  });

  test.each([
    'nav/settings/build/waived.json',
    'nav/settings/flan/waived.json',
    'nav/settings/plan/../build/waived.json',
    'slow',
  ])('a name that is no settings file of the workflow: %s', (settings) => {
    refuses({ definition: planSettings, settings }, /is not default, quick or/u);
  });

  test('a missing file', () => {
    const settings = 'nav/settings/plan/missing.json';
    refuses({ definition: planSettings, settings }, /has no file .*missing\.json/u);
  });

  test('a commit that is not pinned, and one git lacks', () => {
    const asked = { definition: planSettings, settings: 'nav/settings/plan/waived.json' };
    refuses({ ...asked, commit: 'HEAD' }, /HEAD is not the full hash/u);
    throws(() => resolve({ ...asked, commit: 'a'.repeat(40) }), PuniPlanningSettingsUnreadable);
  });
});

describe('[p20] a waiver', () => {
  const waived = { definition: planSettings, settings: 'nav/settings/plan/waived.json' };

  test('counts from a committed file, and its stress with it', () => {
    const { values } = resolve(waived);
    expect([values.acceptance, values.stress.enabled]).toEqual(['waived', false]);
  });

  test('is refused from settings-override, even over a file that waives', () => {
    const set = '{"acceptance":"waived"}';
    refuses({ definition: planSettings, set }, /settings-override cannot waive/u);
    refuses({ ...waived, set }, /settings-override cannot waive/u);
  });

  test('is refused from an uncommitted file, and an uncommitted edit does not count', () => {
    const directory = 'nav/settings/plan';
    const refused = { definition: planSettings, settings: `${directory}/uncommitted.json` };
    refuses(refused, /has no file/u);
    const edited = resolve({ definition: planSettings, settings: `${directory}/edited.json` });
    expect(edited.values.acceptance).toBe('owner');
  });

  test('keeps set from changing anything, unless set takes the waiver back', () => {
    refuses(
      { ...waived, set: '{"stress":{"enabled":true}}' },
      /settings-override cannot change stress/u,
    );
    expect(resolve({ ...waived, set: '{}' }).values.acceptance).toBe('waived');
    const set = '{"acceptance":"owner","stress":{"enabled":true}}';
    const { values } = resolve({ ...waived, set });
    expect([values.acceptance, values.stress.enabled]).toEqual(['owner', true]);
  });
});

describe("[p20] delegating the owner's decisions", () => {
  const delegated = { definition: planSettings, settings: 'nav/settings/plan/delegated.json' };

  test('counts from a committed file, with its budget', () => {
    expect(resolve(delegated).values.autonomy).toEqual({ mode: 'delegate', budget: { hours: 8 } });
  });

  test('is refused from settings-override, even over a file that delegates', () => {
    const set = '{"autonomy":{"mode":"delegate"}}';
    refuses(
      { definition: planSettings, set },
      /settings-override cannot delegate the owner's decisions/u,
    );
    refuses({ ...delegated, set }, /settings-override cannot delegate the owner's decisions/u);
  });

  test('keeps set from changing anything, unless set takes the delegation back', () => {
    refuses(
      { ...delegated, set: '{"stress":{"rounds":1}}' },
      /settings-override cannot change stress/u,
    );
    const { values } = resolve({ ...delegated, set: '{"autonomy":{"mode":"owner"}}' });
    expect(values.autonomy?.mode).toBe('owner');
  });

  test('goes with waiving acceptance only with the bars of autonomy.accept', () => {
    const both = { definition: planSettings, settings: 'nav/settings/plan/both.json' };
    refuses(both, /waives their acceptance only with autonomy\.accept/u);
    const afk = { definition: planSettings, settings: 'nav/settings/plan/afk.json' };
    expect(resolve(afk).values.autonomy?.accept).toEqual({ ownerAt: 70, agentFrom: 70 });
    const inert = { definition: planSettings, settings: 'nav/settings/plan/inert.json' };
    refuses(inert, /autonomy\.accept does nothing unless acceptance is waived/u);
  });

  test("is the owner's where the settings say nothing of it", () => {
    expect(resolve({ definition: planSettings }).values.autonomy).toBeUndefined();
  });
});

describe('[p20] planning together with the person', () => {
  test('together is taken with a waived acceptance and the bars of autonomy.accept, and refused without either', () => {
    const at = (name: string) => ({
      definition: planSettings,
      settings: `nav/settings/plan/${name}`,
    });
    const { values } = resolve(at('together.json'));
    expect([values.together, values.autonomy?.accept]).toEqual([
      true,
      { ownerAt: 70, agentFrom: 60 },
    ]);
    const refusal = /together needs acceptance waived and the bars of autonomy\.accept/u;
    refuses(at('together-owned.json'), refusal);
    refuses(at('together-unbarred.json'), refusal);
    expect(resolve(at('afk.json')).values.together).toBeUndefined();
  });
});

// Hosted qualification range fixture.
