import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { checkoutModule, formatRegistry } from '@puni-monorepo/shared-checkout';
import { recordsModule } from '@puni-monorepo/shared-records';
import { PuniServiceCallRefused } from '@puni-monorepo/shared-service';
import {
  closeAfterEach,
  runTestCliCommand,
  testEnv,
  fixtureRemotes,
  type PuniMemoryHostOptions,
  type PuniMemoryTree,
  createMemoryHost,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import type { PuniPlanAddRequest } from './contract';
import { planCommandBindings } from './group';
import { navigatorPlanModule } from './module';
import { asInTheCheckout } from './plan.test-host';

const track = closeAfterEach();

const state = '/w/demo';
const records = '/w/demo-records';
const filed = 'nav/plans/2031-04-05-first-plan.md';

const pair: PuniMemoryTree = {
  [`${state}/puni.json`]: formatRegistry('system-state', fixtureRemotes, 1),
  [`${records}/AGENTS.md`]: '# records\n',
};

const request: PuniPlanAddRequest = {
  kind: 'navigator plan add',
  title: 'First plan',
  topics: 'ops,k3s',
  summary: 'The first plan.',
};

function open(
  tree: PuniMemoryTree = pair,
  options: PuniMemoryHostOptions = { heads: { [state]: 'abc1234' } },
) {
  const host = createMemoryHost(tree, options);
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([checkoutModule, recordsModule, navigatorPlanModule])
      .withServices({ ...host.services, remoteRecords: asInTheCheckout })
      .buildContainer(),
  );
  const services = () => container.resolve('navigatorPlanServices');
  const run = (changes: Partial<PuniPlanAddRequest> = {}, cwd = state) =>
    runTestCliCommand(
      { commands: planCommandBindings, services: services() },
      'navigator plan add',
      { ...request, ...changes },
      cwd,
    );
  return { host, run, services };
}

describe('[p20] the navigator plan add service', () => {
  test('files from the workspace root of its env and answers the filed path', async () => {
    const { host, services } = open({ ...pair, [`${state}/notes/body.md`]: 'Steps.\n' });
    const service = services()['navigator plan add'];

    const answer = await service.run({
      input: {
        title: 'First plan',
        topics: 'ops',
        summary: 'The first plan.',
        bodyFile: 'body.md',
      },
      env: testEnv(`${state}/notes`),
    });

    expect(service.name).toBe('navigator plan add');
    expect(answer).toEqual({ output: { path: filed } });
    expect(host.nodes.get(`${records}/${filed}`)).toEndWith('---\n\nSteps.\n');
  });

  test('throws a refusal as CallRefused', async () => {
    const { services } = open();

    const service = services()['navigator plan add'];
    const caught: unknown = await service
      .run({ input: { title: '', topics: 'ops', summary: 'x' }, env: testEnv(state) })
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    expect(caught).toBeInstanceOf(PuniServiceCallRefused);
  });

  test.each([
    [{ topics: 'Not A Slug' }, 'record-values'],
    [{ title: '!' }, 'record-values'],
    [{ bodyFile: 'missing.md' }, undefined],
    [{ supersedes: 'nav/plans/missing.md' }, undefined],
    [{ supersedes: '' }, undefined],
  ])('the refusal of %j says other values repair it: %p', async (changes, repair) => {
    const input = { title: 'First plan', topics: 'ops', summary: 'x', ...changes };
    await rejects(
      open()
        .services()
        ['navigator plan add'].run({ input, env: testEnv(state) }),
      (caught: unknown) =>
        caught instanceof PuniServiceCallRefused && caught.details.repair === repair,
    );
  });
});

describe('navigator plan add', () => {
  test('[p10] files the plan against the state HEAD, prints its path and exits 0', async () => {
    const { host, run } = open();
    expect(await run()).toEqual({ code: 0, stdout: `${filed}\n`, stderr: '' });
    expect(host.nodes.get(`${records}/${filed}`)).toBe(
      '---\npuni-doc-type: record\nkind: plan\ntitle: First plan\ndate: 2031-04-05\ncommit: abc1234\ntopics: ops, k3s\nsummary: The first plan.\n---\n\n# First plan\n',
    );
  });

  test('[p20] the body file is found from the directory the command started in', async () => {
    const { host, run } = open({ ...pair, [`${state}/notes/body.md`]: 'Steps.\n' });
    expect((await run({ bodyFile: 'body.md' }, `${state}/notes`)).code).toBe(0);
    expect(host.nodes.get(`${records}/${filed}`)).toEndWith('---\n\nSteps.\n');
  });

  test.each([
    [{ title: '' }, 'error: title is empty; expected non-empty text on one line\n'],
    [
      { title: '?!' },
      'error: title "?!" gives an empty file name; it needs at least one letter or digit\n',
    ],
    [
      { topics: 'Ops' },
      'error: topics has invalid entries ["Ops"]; expected 1 to 5 comma-separated topics, each lower-case letters and digits joined by single hyphens, no duplicates\n',
    ],
    [{ bodyFile: 'missing.md' }, `error: the body file ${state}/missing.md does not exist\n`],
  ] as const)('[p20] %j is refused with one error line and exit 2', async (changes, stderr) => {
    const { host, run } = open();
    expect(await run(changes)).toEqual({ code: 2, stdout: '', stderr });
    expect(host.nodes.has(`${records}/${filed}`)).toBe(false);
  });

  test('[p20] an existing record is refused with exit 2 and kept', async () => {
    const { host, run } = open({ ...pair, [`${records}/${filed}`]: 'kept' });
    expect(await run()).toEqual({
      code: 2,
      stdout: '',
      stderr: `error: ${filed} already exists in the records repository; a record is never overwritten, so give another title or wait a day\n`,
    });
    expect(host.nodes.get(`${records}/${filed}`)).toBe('kept');
  });

  test('[p20] a state repository with no commit is defective: one error line saying how to fix it, exit 1', async () => {
    expect(await open(pair, {}).run()).toEqual({
      code: 1,
      stdout: '',
      stderr: `error: the HEAD commit of ${state} cannot be read: ${state} has no commit; fix: commit in ${state} so that HEAD names a commit, then rerun\n`,
    });
  });

  test('[p30] a body file that cannot be read is one error line and exit 1', async () => {
    const { run } = open({ ...pair, [`${state}/body`]: { directory: true } });
    expect(await run({ bodyFile: 'body' })).toEqual({
      code: 1,
      stdout: '',
      stderr: `error: cannot read ${state}/body: EISDIR: ${state}/body\n`,
    });
  });

  test('[p20] a missing records checkout is one error line, exit 1', async () => {
    const run = await open({ [`${state}/puni.json`]: pair[`${state}/puni.json`] ?? '' }).run();
    expect([run.code, run.stdout]).toEqual([1, '']);
    expect(run.stderr).toStartWith(
      `error: the system-records repository is not checked out at ${records}; `,
    );
  });
});
