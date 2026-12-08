import { parse } from '@optique/core';
import { describe, expect, test } from 'bun:test';
import { checkoutModule, formatRegistry } from '@puni-monorepo/shared-checkout';
import { recordsModule } from '@puni-monorepo/shared-records';
import {
  closeAfterEach,
  runTestCliCommand,
  fixtureRemotes,
  type PuniMemoryHostOptions,
  type PuniMemoryTree,
  createMemoryHost,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import type { PuniDashRunLogRequest } from './contract';
import { dashRunCommandBindings, dashRunParser } from './group';
import { dashRunModule } from './module';

const track = closeAfterEach();

const state = '/w/demo';
const records = '/w/demo-records';
const filed = 'bur/assessments/2031-04-05-nightly-build.md';

const pair: PuniMemoryTree = {
  [`${state}/puni.json`]: formatRegistry('system-state', fixtureRemotes, 1),
  [`${records}/AGENTS.md`]: '# records\n',
};

const request: PuniDashRunLogRequest = {
  kind: 'dash run log',
  title: 'Nightly build',
  topics: 'build,ci',
  summary: 'The build passed in four minutes.',
};

function open(
  tree: PuniMemoryTree = pair,
  options: PuniMemoryHostOptions = { heads: { [state]: 'abc1234' } },
) {
  const host = createMemoryHost(tree, options);
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([checkoutModule, recordsModule, dashRunModule])
      .withServices(host.services)
      .buildContainer(),
  );
  const run = (changes: Partial<PuniDashRunLogRequest> = {}) =>
    runTestCliCommand(
      { commands: dashRunCommandBindings, services: container.resolve('dashRunServices') },
      'dash run log',
      { ...request, ...changes },
      state,
    );
  return { host, run };
}

describe('[p20] runParser', () => {
  test('a bare run asks for its help', () => {
    expect(parse(dashRunParser, [])).toEqual({
      success: true,
      value: { kind: 'help', path: ['run'] },
    });
  });

  test.each(['stray', '--bogus', 'log --title T'])('%s is refused', (line) => {
    expect(parse(dashRunParser, line.split(' ')).success).toBe(false);
  });
});

describe('dash run log', () => {
  test('[p10] files an assessment with Command, Outcome and Evidence sections, prints its path, exits 0', async () => {
    const { host, run } = open();
    expect(await run()).toEqual({ code: 0, stdout: `${filed}\n`, stderr: '' });
    expect(host.nodes.get(`${records}/${filed}`)).toBe(
      '---\npuni-doc-type: record\nkind: assessment\ntitle: Nightly build\ndate: 2031-04-05\ncommit: abc1234\ntopics: build, ci\nsummary: The build passed in four minutes.\n---\n\n# Nightly build\n\n## Command\n\n## Outcome\n\n## Evidence\n',
    );
  });

  test('[p20] a bad topic is refused with one error line and exit 2', async () => {
    const { host, run } = open();
    const refused = await run({ topics: 'Build' });
    expect([refused.code, refused.stdout]).toEqual([2, '']);
    expect(refused.stderr).toStartWith('error: topics has invalid entries ["Build"]; ');
    expect(host.nodes.has(`${records}/${filed}`)).toBe(false);
  });

  test('[p20] a state repository with no commit is defective: one error line, exit 1', async () => {
    const defective = await open(pair, {}).run();
    expect([defective.code, defective.stdout]).toEqual([1, '']);
    expect(defective.stderr).toStartWith(`error: the HEAD commit of ${state} cannot be read: `);
  });
});
