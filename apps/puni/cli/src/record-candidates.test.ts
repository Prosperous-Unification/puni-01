import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { rejects } from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { removeScratchDirectoriesAfterEach, runGit, testEnv } from '@puni-monorepo/shared-testing';
import { sha256 } from '@puni-monorepo/shared-workflow';
import { PuniServiceCallRefused } from '@puni-monorepo/shared-service';
import { openPuniSdk } from './composition';
import { plain } from './governed-pair.test-host';
import { makeStateRepository } from './repository.test-host';

const scratchDirectories = removeScratchDirectoriesAfterEach();
const at = '2031-04-05T06:07:08.000Z';

test('[p20] the SDK publishes a filing or status move and refuses a filed body rewrite before pushing', async () => {
  const state = makeStateRepository(scratchDirectories);
  const records = join(dirname(state), 'demo-records');
  const remote = join(dirname(state), 'remote.git');
  mkdirSync(records);
  writeFileSync(
    join(records, 'AGENTS.md'),
    '---\npuni-doc-type: agents\n---\n\n# records\n\nIdeas lie in `ideas/`.\n',
  );
  symlinkSync('AGENTS.md', join(records, 'CLAUDE.md'));
  runGit(records, ['init', '-q', '-b', 'trunk']);
  for (const [key, value] of [
    ['user.name', 't'],
    ['user.email', 't@t'],
    ['commit.gpgSign', 'false'],
    ['core.hooksPath', '.git/hooks'],
  ] as const) {
    runGit(records, ['config', key, value]);
  }
  runGit(records, ['add', '-A']);
  runGit(records, ['commit', '-qm', 'records']);
  runGit(dirname(state), ['init', '-q', '--bare', '-b', 'trunk', remote]);
  runGit(records, ['remote', 'add', 'origin', remote]);
  runGit(records, ['push', '-q', 'origin', 'trunk']);

  const sdk = openPuniSdk();
  try {
    const env = testEnv(state);
    const { output: candidate, meta } = await sdk.puni.burokrat.record.file({
      input: {
        repository: {
          root: records,
          remote: 'origin',
          branch: 'trunk',
          destination: sha256(remote),
        },
        date: '2031-04-05',
        title: 'New thing',
        topics: 'fixtures',
        summary: 'A new thing.',
        commit: 'abc1234',
        body: '# New thing\n',
        document: {
          schema: 'puni.plan/7',
          revision: 1,
          run: {
            ...{ id: 'run-one', workflow: 'plan', definitionDigest: 'a'.repeat(64) },
            ...{ startedAt: at, endedAt: at },
          },
          replaces: [],
          reshaped: false,
          size: 'normal',
          settings: {},
          rounds: [],
          reviews: [],
          points: [],
          confidence: 100,
          calibration: { brier: { score: null, of: 0 }, recommended: { hits: 0, of: 0 } },
          outcome: 'abandoned',
          reason: 'No longer wanted.',
        },
        predecessors: [],
      },
      env,
    });
    expect(meta.service).toBe('burokrat record file');
    const { output: verdict } = await sdk.puni.burokrat.record.check({ input: candidate, env });
    expect(verdict).toEqual({ blocks: [], others: [] });
    const { output: outcome } = await sdk.puni.burokrat.record.publish({ input: candidate, env });
    expect(outcome).toMatchObject({ kind: 'published', checkout: 'forwarded', notes: [] });
    if (candidate.path === undefined) throw new Error('The filing returned no path');
    const path = join(records, candidate.path);
    const filed = readFileSync(path, 'utf8');
    expect(filed).toContain('"outcome": "abandoned"');

    writeFileSync(path, filed.replace('# New thing', '# Edited thing'));
    plain(records, 'add', '--', candidate.path);
    plain(records, 'commit', '-qm', 'edit the filed body');
    const commit = plain(records, 'rev-parse', 'HEAD');
    const rewrite = { ...candidate, run: 'rewrite', base: candidate.commit, commit };
    await rejects(
      sdk.puni.burokrat.record.publish({ input: rewrite, env }),
      (caught) =>
        caught instanceof PuniServiceCallRefused &&
        caught.message.includes('records.lifecycle') &&
        caught.message.includes('changes its body'),
    );
    expect(plain(remote, 'rev-parse', 'trunk')).toBe(candidate.commit);

    plain(records, 'reset', '--hard', candidate.commit);
    const { output: moved } = await sdk.puni.burokrat.record.status({
      input: { record: candidate.record.path, status: '040-completed' },
      env,
    });
    expect(moved.previous).toBe('010-draft');
    plain(records, 'add', '-A');
    plain(records, 'commit', '-qm', 'archive the record');
    const archived = plain(records, 'rev-parse', 'HEAD');
    const { output: status } = await sdk.puni.burokrat.record.publish({
      input: { ...rewrite, run: 'archive', commit: archived, path: moved.path },
      env,
    });
    expect(status).toMatchObject({ kind: 'published', commit: archived });
    expect(plain(remote, 'rev-parse', 'trunk')).toBe(archived);
  } finally {
    await sdk.close();
  }
});
