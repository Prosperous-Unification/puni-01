import { expect, test } from 'bun:test';
import { checkoutModule, formatRegistry } from '@puni-monorepo/shared-checkout';
import { recordsModule } from '@puni-monorepo/shared-records';
import {
  closeAfterEach,
  createMemoryHost,
  fixtureRemotes,
  testEnv,
} from '@puni-monorepo/shared-testing';
import { sha256 } from '@puni-monorepo/shared-workflow';
import { DiBag } from 'di-bag';
import { plan } from './candidate.test-host';
import { burokratRecordModule } from './module';

const track = closeAfterEach();

test('[p20] a records candidate can be filed, checked and published with the memory repository adapter', async () => {
  const [state, records, remote] = ['/demo', '/demo-records', '/remote'];
  const body = '# A plan from memory\n\nEvidence from the source repository.\n';
  const stateFiles = {
    'puni.json': formatRegistry('system-state', fixtureRemotes, 6),
    'evidence.md': body,
  };
  const committed = { 'AGENTS.md': '# Records\n' };
  const memory = createMemoryHost(
    {},
    {
      repositories: {
        [state]: { committed: stateFiles },
        [records]: { committed, remotes: { origin: [remote] } },
        [remote]: { committed, bare: true },
      },
    },
  );
  const git = memory.services.git();
  const checked: {
    commit: string;
    files: readonly string[];
    range?: { base: string; head: string };
  }[] = [];
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([checkoutModule, recordsModule, burokratRecordModule])
      .withServices({
        ...memory.services,
        recordsCheck: () => ({
          judge: (_cwd: string, root: string, range?: { base: string; head: string }) => {
            const head = git.readFullHead(root);
            if ('failure' in head) throw new Error(head.failure);
            const tree = git.listCommittedFiles(root, head.text);
            if ('failure' in tree) throw new Error(tree.failure);
            checked.push({
              commit: head.text,
              files: tree.files,
              ...(range === undefined ? {} : { range }),
            });
            return [];
          },
        }),
      })
      .buildContainer(),
  );
  const services = container.resolve('burokratCandidateServices');
  const source = git.readFullHead(state);
  if ('failure' in source) throw new Error(source.failure);
  const evidence = git.readCommittedText(state, source.text, 'evidence.md');
  if (!('text' in evidence)) throw new Error('the memory source lacks evidence.md');

  const env = testEnv(state);
  const { output: candidate } = await services['burokrat record file'].run({
    env,
    input: {
      repository: { root: records, remote: 'origin', branch: 'main', destination: sha256(remote) },
      date: '2031-04-05',
      title: 'A plan from memory',
      topics: 'fixture',
      summary: 'Evidence from memory.',
      commit: source.text,
      body: evidence.text,
      document: plan('from-memory', []),
      predecessors: [],
    },
  });
  const { output: check } = await services['burokrat record check'].run({ env, input: candidate });
  expect(check).toEqual({ blocks: [], others: [] });
  const snapshot = { commit: candidate.commit, files: ['AGENTS.md', candidate.record.path] };
  const history = { ...snapshot, range: { base: candidate.base, head: candidate.commit } };
  expect(checked).toEqual([snapshot, history]);
  const publish = () => services['burokrat record publish'].run({ env, input: candidate });
  expect((await publish()).output).toMatchObject({ kind: 'published', commit: candidate.commit });
  expect((await publish()).output).toMatchObject({ kind: 'published', commit: candidate.commit });
  expect(checked).toEqual([snapshot, history, snapshot, history]);
  expect(git.fetchDefaultBranch(records, 'origin')).toEqual({
    branch: 'main',
    commit: candidate.commit,
  });
  const published = git.readCommittedText(remote, 'main', candidate.record.path);
  if (!('text' in published)) throw new Error('the published commit lacks its candidate record');
  expect(published.text).toContain(body.trimEnd());
});

// Hosted qualification range fixture.
