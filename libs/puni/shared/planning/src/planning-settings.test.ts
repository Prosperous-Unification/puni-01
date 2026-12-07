import { beforeAll, describe, expect, test } from 'bun:test';
import { ok, throws } from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  closeAfterEach,
  nodeHostModule,
  removeScratchDirectoriesAfterAll,
  runGit,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import {
  inspectSettings,
  intentSettings,
  planningModule,
  planSettings,
  PuniPlanningSettingsRefused,
  type PuniPlanningSettingsRequest,
  PuniPlanningSettingsUnreadable,
  type PuniAcceptanceSettings,
} from './index';

const scratch = removeScratchDirectoriesAfterAll();
const track = closeAfterEach();
const open = () =>
  DiBag.createBuilder().withInstalledModules([nodeHostModule, planningModule]).buildContainer();
let root = '';
let commit = '';

const committed = {
  'inspect/team.json': '{"maxRounds":4,"interview":{"top":3,"mode":"top"}}',
  'inspect/typo.json': '{"interview":{"topp":3}}',
  'inspect/gated.json': '{"stop":{"gate":{"below":0.3,"afterRound":2}}}',
  'intent/waived.json': '{"acceptance":"waived"}',
  'plan/waived.json': '{"acceptance":"waived","stress":{"enabled":false}}',
  'plan/edited.json': '{}',
  'plan/lean.json': '{"stress":{"rounds":1,"minImpact":5,"minConfidence":0.5}}',
  'plan/delegated.json': '{"autonomy":{"mode":"delegate","budget":{"hours":8}}}',
  'plan/both.json': '{"acceptance":"waived","autonomy":{"mode":"delegate"}}',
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

describe('precedence', () => {
  test('the defaults stand alone, and pass their own rules', () => {
    const resolved = [
      resolve({ definition: inspectSettings }),
      resolve({ definition: intentSettings }),
      resolve({ definition: planSettings }),
    ];
    const defaults = [inspectSettings, intentSettings, planSettings].map((each) => each.defaults);
    expect(resolved.map(({ values }): unknown => values)).toEqual(defaults);
    for (const { source, commit: at, overrides, values } of resolved) {
      expect([source, at, overrides, values.acceptance]).toEqual(['default', null, {}, 'owner']);
    }
  });

  test('set beats the file, the file beats the defaults, and objects merge', () => {
    const settings = 'nav/settings/inspect/team.json';
    const overrides = { maxRounds: 3, interview: { mode: 'all' } };
    const set = JSON.stringify(overrides);
    const { defaults } = inspectSettings;
    expect(resolve({ definition: inspectSettings, settings, set })).toEqual({
      source: settings,
      commit,
      digest: createHash('sha256').update(committed['inspect/team.json']).digest('hex'),
      overrides,
      values: {
        ...defaults,
        maxRounds: 3,
        interview: { ...defaults.interview, top: 3, mode: 'all' },
      },
    });
  });

  test('a lean file makes changes once and notes small or unsure points', () => {
    const settings = 'nav/settings/plan/lean.json';
    const { stress } = resolve({ definition: planSettings, settings }).values;
    expect(stress).toMatchObject({ rounds: 1, minImpact: 5, minConfidence: 0.5, ownerAt: 7 });
    expect(resolve({ definition: planSettings }).values.stress.minConfidence).toBeUndefined();
    refuses({ definition: planSettings, set: '{"stress":{"minConfidence":1.5}}' }, /minConfidence/);
  });

  test('a single value replaces an object', () => {
    const settings = 'nav/settings/inspect/gated.json';
    const asked = { definition: inspectSettings, settings };
    expect(resolve(asked).values.stop.gate).toEqual({ below: 0.3, afterRound: 2 });
    expect(resolve({ ...asked, set: '{"stop":{"gate":null}}' }).values.stop.gate).toBeNull();
  });

  test('quick is short, asks its owner a few questions, makes changes once and keeps acceptance', () => {
    const settings = 'quick';
    const inspect = resolve({ definition: inspectSettings, settings });
    const intent = resolve({ definition: intentSettings, settings });
    const plan = resolve({ definition: planSettings, settings });
    expect([inspect.source, inspect.commit]).toEqual(['quick', null]);
    expect([inspect, intent, plan].map(({ values }) => values.acceptance)).toEqual([
      'owner',
      'owner',
      'owner',
    ]);
    const { minRounds, maxRounds, interview, questions } = inspect.values;
    expect([minRounds, maxRounds, interview.mode]).toEqual([1, 1, 'top']);
    expect(interview.top).toBe(questions.max);
    expect(plan.values.stress).toEqual({ ...planSettings.defaults.stress, rounds: 1 });
    expect(plan.digest).not.toBe(resolve({ definition: planSettings }).digest);
  });
});

describe('refused settings', () => {
  test.each(['{"extra":1}', '{"stress":{"extra":1}}', '{"__proto__":{"extra":1}}'])(
    'an unknown key in set: %s',
    (set) => {
      refuses({ definition: planSettings, set }, /(?:extra|__proto__).* must be removed/u);
    },
  );

  test('an unknown key in the file', () => {
    const settings = 'nav/settings/inspect/typo.json';
    refuses({ definition: inspectSettings, settings }, /interview\.topp must be removed/u);
  });

  test.each([
    ['{"questions":{"min":11}}', /questions\.min is 11, above questions\.max, which is 10/u],
    ['{"options":{"min":6}}', /options\.min is 6, above options\.max, which is 5/u],
    ['{"minRounds":6}', /minRounds is 6, above maxRounds, which is 5/u],
    ['{"reconcile":true,"interview":{"mode":"none"}}', /nobody could say which plans belong/u],
    ['{"stop":{"gate":{"below":0.85,"afterRound":1}}}', /gate\.below is 0\.85, not below/u],
  ])('fields of inspect that contradict: %s', (set, message) => {
    refuses({ definition: inspectSettings, set }, message);
  });

  test('fields of plan that contradict', () => {
    const set = '{"stress":{"minImpact":8}}';
    refuses({ definition: planSettings, set }, /minImpact is 8, above stress\.ownerAt/u);
  });

  test.each(['{"stress":{"ownerAt":11}}', '{"stress":{"minImpact":0}}', '{"stress":null}'])(
    'a value outside its type: %s',
    (set) => {
      refuses({ definition: planSettings, set }, /stress.* must be/u);
    },
  );

  test.each(['{', '[]', 'null'])('a set that is no JSON object: %s', (set) => {
    refuses({ definition: planSettings, set }, /the input settings-override is not/u);
  });

  test.each(['text', 'list'])('a file that is no JSON object: %s', (name) => {
    const settings = `nav/settings/plan/${name}.json`;
    refuses({ definition: planSettings, settings }, /\.json is not/u);
  });

  test.each([
    'nav/settings/intent/waived.json',
    'nav/settings/flan/waived.json',
    'nav/settings/plan/../intent/waived.json',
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

describe('a waiver', () => {
  const waived = { definition: planSettings, settings: 'nav/settings/plan/waived.json' };

  test('counts from a committed file, and its stress with it', () => {
    const { values } = resolve(waived);
    expect([values.acceptance, values.stress.enabled]).toEqual(['waived', false]);
  });

  test('is refused from settings-override, even over a file that waives', () => {
    const set = '{"acceptance":"waived"}';
    refuses({ definition: intentSettings, set }, /settings-override cannot waive/u);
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
    const intent = { definition: intentSettings, settings: 'nav/settings/intent/waived.json' };
    refuses({ ...intent, set: '{"traceAt":5}' }, /settings-override cannot change traceAt/u);
    expect(resolve({ ...waived, set: '{}' }).values.acceptance).toBe('waived');
    const set = '{"acceptance":"owner","stress":{"enabled":true}}';
    const { values } = resolve({ ...waived, set });
    expect([values.acceptance, values.stress.enabled]).toEqual(['owner', true]);
  });
});

describe("delegating the owner's decisions", () => {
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

  test('cannot go with waiving acceptance', () => {
    const both = { definition: planSettings, settings: 'nav/settings/plan/both.json' };
    refuses(both, /cannot also waive their acceptance/u);
  });

  test("is the owner's where the settings say nothing of it", () => {
    expect(resolve({ definition: planSettings }).values.autonomy).toBeUndefined();
  });
});
