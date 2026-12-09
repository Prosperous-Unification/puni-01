import { parse } from '@optique/core';
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { checkoutModule, formatRegistry, ideaRulesVersion } from '@puni-monorepo/shared-checkout';
import {
  type PuniRecordDataSchemas,
  type PuniRecordKind,
  recordsModule,
} from '@puni-monorepo/shared-records';
import {
  closeAfterEach,
  fixtureRemotes,
  type PuniMemoryTree,
  createMemoryHost,
  runTestCliCommand,
} from '@puni-monorepo/shared-testing';
import { type } from 'arktype';
import { DiBag } from 'di-bag';
import type { PuniRecordListRequest } from './contract';
import { recordCommandBindings, recordParser } from './group';
import { burokratRecordModule } from './module';
import { createRecordServices } from './record-services.feature';

const track = closeAfterEach();

const state = '/w/demo';
const records = '/w/demo-records';
const command = 'burokrat record list';
const fix = '; fix: correct each record named, in the records repository\n';

/** Fixture schemas: a plan may hold a data block with an outcome, a research record must hold one. */
const schemas: PuniRecordDataSchemas = {
  plan: {
    presence: 'optional',
    versions: { 6: type({ '+': 'reject', schema: "'puni.plan/6'", outcome: 'string' }) },
  },
  research: {
    presence: 'required',
    versions: { 1: type({ '+': 'reject', schema: "'puni.research/1'" }) },
  },
};

interface Fixture {
  readonly day: string;
  readonly kind?: 'plan' | 'research';
  /** Further front-matter lines. */
  readonly extra?: string;
  /** The outcome its data block says; without one it holds no block. */
  readonly outcome?: string;
}

function pathOf({ day, kind = 'plan' }: Fixture): string {
  return `nav/${kind === 'plan' ? 'plans' : kind}/${day}-note.md`;
}

function bodyOf({ outcome }: Fixture): string {
  const document = JSON.stringify({ schema: 'puni.plan/6', outcome });
  return `\n# Note\n${outcome === undefined ? '' : `\n\`\`\`json puni-data\n${document}\n\`\`\`\n`}`;
}

function textOf(fixture: Fixture): string {
  const { day, kind = 'plan', extra = '' } = fixture;
  return `---\nkind: ${kind}\ntitle: Note of ${day}\ndate: ${day}\n${extra}---\n${bodyOf(fixture)}`;
}

function treeOf(fixtures: readonly Fixture[]): PuniMemoryTree {
  return Object.fromEntries(
    fixtures.map((fixture) => [`${records}/${pathOf(fixture)}`, textOf(fixture)]),
  );
}

function listed(fixture: Fixture) {
  const digest = createHash('sha256').update(bodyOf(fixture), 'utf8').digest('hex');
  return {
    title: `Note of ${fixture.day}`,
    date: fixture.day,
    ref: { path: pathOf(fixture), digest },
    path: pathOf(fixture),
  };
}

function open(tree: PuniMemoryTree) {
  const host = createMemoryHost({
    [`${state}/puni.json`]: formatRegistry('system-state', fixtureRemotes, 1),
    [`${records}/AGENTS.md`]: '# records\n',
    ...tree,
  });
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([checkoutModule, recordsModule, burokratRecordModule])
      .withServices(host.services)
      .withServices({ recordsCheck: () => ({ judge: () => [] }) })
      .withServices({ servicesOverFixtureSchemas: createRecordServices(schemas) })
      .buildContainer(),
  );
  const shipped = container.resolve('burokratRecordServices');
  const fixture = container.resolve('servicesOverFixtureSchemas');
  const run = (changes: Partial<PuniRecordListRequest> = {}, services = shipped) =>
    runTestCliCommand(
      { commands: recordCommandBindings, services },
      command,
      { kind: command, recordKind: 'plan', current: false, json: false, ...changes },
      state,
    );
  const list = async (
    changes: Partial<PuniRecordListRequest> = {},
    services = shipped,
  ): Promise<unknown> => {
    const { code, stdout, stderr } = await run({ json: true, ...changes }, services);
    expect([code, stderr]).toEqual([0, '']);
    return JSON.parse(stdout);
  };
  return { fixture, shipped, run, list };
}

const first: Fixture = { day: '2031-04-05' };
const superseded: Fixture = {
  day: '2031-04-06',
  extra: 'superseded-by: nav/plans/2031-04-07-note.md\n',
};
const successor: Fixture = {
  day: '2031-04-07',
  extra: 'supersedes: nav/plans/2031-04-06-note.md\n',
};
const research: Fixture = { day: '2031-04-08', kind: 'research' };

describe(command, () => {
  test('[p10] lists every record of the kind, and no other, by path', async () => {
    const { run, list } = open(treeOf([superseded, first, research]));
    expect(await list()).toEqual([listed(first), listed(superseded)]);
    const { digest, path } = listed(research).ref;
    expect(await run({ recordKind: 'research' })).toEqual({
      code: 0,
      stdout: `2031-04-08 ${digest} ${path} Note of 2031-04-08\n`,
      stderr: '',
    });
    expect((await run({ recordKind: 'adr' })).stdout).toBe('no records\n');
    expect(await list({ recordKind: 'adr' })).toEqual([]);
  });

  test('[p10] --current leaves out a superseded record', async () => {
    const { list } = open(treeOf([first, superseded, successor]));
    expect(await list({ current: true })).toEqual([listed(first), listed(successor)]);
  });

  test.each([
    ['the older', [superseded, { day: '2031-04-07' }], 'superseded-by', 'supersedes'],
    ['the newer', [{ day: '2031-04-06' }, successor], 'supersedes', 'superseded-by'],
  ] as const)(
    '[p20] --current names a supersession only %s record names, and a list of another kind does not',
    async (_who, fixtures, says, answer) => {
      const { run, list } = open(treeOf([...fixtures, research]));
      const [path, other] = fixtures
        .toSorted((left, right) => Number('extra' in right) - Number('extra' in left))
        .map(pathOf);
      expect(await run({ current: true })).toEqual({
        code: 1,
        stdout: '',
        stderr: `error: ${path ?? ''} ${says} ${other ?? ''}, which does not say ${answer}: ${path ?? ''}${fix}`,
      });
      expect(await list()).toEqual(fixtures.map(listed));
      expect(await list({ recordKind: 'research', current: true })).toEqual([listed(research)]);
    },
  );

  test('[p20] --current follows a supersession by a record of another kind, each of a list', async () => {
    const older = [
      { day: '2031-04-06', extra: `superseded-by: ${pathOf(research)}\n` },
      { day: '2031-04-07', extra: `superseded-by: ${pathOf(research)}\n` },
    ];
    const newer = { ...research, extra: `supersedes: ${older.map(pathOf).join(', ')}\n` };
    const { list } = open(treeOf([first, ...older, newer]));
    expect(await list({ current: true })).toEqual([listed(first)]);
  });

  test.each(['rejected', 'abandoned', 'conflict'])(
    '[p20] --current leaves out a record whose outcome is %s, and keeps an accepted one',
    async (outcome) => {
      const accepted: Fixture = { day: '2031-04-09', outcome: 'accepted' };
      const dead: Fixture = { day: '2031-04-10', outcome };
      const { fixture, list } = open(treeOf([first, accepted, dead]));
      expect(await list({ current: true }, fixture)).toEqual([listed(first), listed(accepted)]);
      expect(await list({}, fixture)).toEqual([listed(first), listed(accepted), listed(dead)]);
    },
  );

  test('[p20] every record that cannot be read is named, and nothing is listed', async () => {
    const { run } = open({
      ...treeOf([first, { ...superseded, extra: 'superseded-by:\n' }]),
      [`${records}/nav/plans/2031-04-11-note.md`]: 'no front matter\n',
      [`${records}/nav/plans/2031-04-12-note.md`]: '---\nkind: plan\ndate: 2031-04-12\n---\n',
    });
    const { code, stdout, stderr } = await run();
    expect([code, stdout]).toEqual([1, '']);
    expect(stderr).toStartWith('error: nav/plans/2031-04-06-note.md superseded-by is ""; ');
    expect(stderr).toContain('; nav/plans/2031-04-11-note.md has front matter that cannot be read');
    expect(stderr).toEndWith(
      `; nav/plans/2031-04-12-note.md has no title; expected non-empty text on one line${fix}`,
    );
  });

  test('[p30] --current names a record whose data block cannot be read', async () => {
    const { fixture, run, list } = open(treeOf([research]));
    expect(await run({ recordKind: 'research', current: true }, fixture)).toEqual({
      code: 1,
      stdout: '',
      stderr: `error: ${pathOf(research)} has 0 puni-data blocks; expected exactly one${fix}`,
    });
    expect(await list({ recordKind: 'research' }, fixture)).toEqual([listed(research)]);
  });

  test('[p20] an unknown kind is refused, by the parser and by the service', async () => {
    expect(parse(recordParser, ['list', '--kind', 'plans']).success).toBe(false);
    expect(parse(recordParser, ['list']).success).toBe(false);
    const { code, stderr } = await open({}).run({ recordKind: 'plans' as PuniRecordKind });
    expect(code).toBe(2);
    expect(stderr).toStartWith('error: kind "plans" is not one of plan, research, ');
  });

  test('[p20] ideas are refused where puni.json pins a rules version before them, and listed from it', async () => {
    expect(await open({}).run({ recordKind: 'idea' })).toEqual({
      code: 2,
      stdout: '',
      stderr: `error: idea records are filed from rules version ${String(ideaRulesVersion)}, and puni.json pins 1; fix: run puni burokrat repo upgrade, then rerun\n`,
    });
    const pinned = {
      [`${state}/puni.json`]: formatRegistry('system-state', fixtureRemotes, ideaRulesVersion),
    };
    expect(await open(pinned).run({ recordKind: 'idea' })).toEqual({
      code: 0,
      stdout: 'no records\n',
      stderr: '',
    });
  });
});

describe('[p20] burokrat record versions', () => {
  const versions = 'burokrat record versions';
  /** A record of `kind` at `path` whose data block names `schema`. */
  const holding = (path: string, kind: string, schema: string) => ({
    [`${records}/${path}`]: `---\nkind: ${kind}\ntitle: A note\ndate: 2031-04-05\n---\n\n\`\`\`json puni-data\n${JSON.stringify({ schema })}\n\`\`\`\n`,
  });
  const run = (tree: PuniMemoryTree) =>
    runTestCliCommand(
      { commands: recordCommandBindings, services: open(tree).shipped },
      versions,
      { kind: versions },
      state,
    );

  test('prints the schema names records of every status hold, by kind, each once and in order', async () => {
    const { code, stdout, stderr } = await run({
      ...treeOf([first, research]),
      ...holding('nav/plans/2031-04-06-note.md', 'plan', 'puni.plan/6'),
      ...holding('nav/plans/040-completed/2031-04-07-note.md', 'plan', 'puni.plan/6'),
      ...holding('nav/research/2031-04-08-a.md', 'research', 'puni.research/10'),
      ...holding('nav/research/2031-04-09-b.md', 'research', 'puni.research/2'),
    });
    expect([code, stderr]).toEqual([0, '']);
    expect(JSON.parse(stdout)).toEqual({
      plan: ['puni.plan/6'],
      research: ['puni.research/2', 'puni.research/10'],
    });
    expect(Object.keys(JSON.parse(stdout) as object)).toEqual(['plan', 'research']);
  });

  test('names every record whose data block cannot be read, and prints nothing', async () => {
    const broken = 'nav/plans/2031-04-06-note.md';
    const { code, stdout, stderr } = await run({
      ...treeOf([first]),
      [`${records}/${broken}`]:
        '---\nkind: plan\ntitle: A note\ndate: 2031-04-06\n---\n\n```json puni-data\n{\n```\n',
    });
    expect([code, stdout]).toEqual([1, '']);
    expect(stderr).toStartWith(`error: ${broken} has a puni-data block that is not JSON: `);
    expect(stderr).toEndWith(fix);
  });

  test('is a command of the group', () => {
    expect(parse(recordParser, ['versions'])).toMatchObject({
      success: true,
      value: { kind: versions },
    });
  });
});
