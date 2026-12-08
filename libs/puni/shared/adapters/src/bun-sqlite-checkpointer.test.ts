import { afterEach, describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunnableConfig } from '@langchain/core/runnables';
import { emptyCheckpoint, type Checkpoint } from '@langchain/langgraph-checkpoint';
import { PuniBunSqliteCheckpointer } from './bun-sqlite-checkpointer.repository';

const open: PuniBunSqliteCheckpointer[] = [];
const directories: string[] = [];
afterEach(() => {
  for (const saver of open.splice(0)) saver.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/** A checkpointer over a new file in a scratch directory, and the file's path. */
function fresh() {
  const directory = mkdtempSync(join(tmpdir(), 'puni-checkpointer-'));
  directories.push(directory);
  const path = join(directory, 'runs.sqlite');
  const saver = new PuniBunSqliteCheckpointer(path);
  open.push(saver);
  return { saver, path };
}

/** A checkpoint `id`, with one channel value. */
function checkpoint(id: string, value: string): Checkpoint {
  return {
    ...emptyCheckpoint(),
    id,
    channel_values: { answer: value },
    channel_versions: { answer: 1 },
  };
}

const metadata = (step: number, source: 'input' | 'loop' = 'loop') => ({
  source,
  step,
  parents: {},
});
const thread = (id: string, checkpointId?: string) => ({
  configurable: {
    thread_id: id,
    checkpoint_ns: '',
    ...(checkpointId === undefined ? {} : { checkpoint_id: checkpointId }),
  },
});

describe('[p20] the bun:sqlite checkpointer', () => {
  test('reads the latest checkpoint of a thread, or one by id, with its parent', async () => {
    const { saver } = fresh();
    const first = await saver.put(thread('t'), checkpoint('1', 'one'), metadata(0, 'input'));
    await saver.put(first, checkpoint('2', 'two'), metadata(1));

    const latest = await saver.getTuple(thread('t'));
    const exact = await saver.getTuple(thread('t', '1'));

    expect(latest?.checkpoint.channel_values).toEqual({ answer: 'two' });
    expect(latest?.config.configurable).toEqual({
      thread_id: 't',
      checkpoint_ns: '',
      checkpoint_id: '2',
    });
    expect(latest?.parentConfig?.configurable).toEqual({
      thread_id: 't',
      checkpoint_ns: '',
      checkpoint_id: '1',
    });
    expect(latest?.metadata).toEqual(metadata(1));
    expect(exact?.checkpoint.channel_values).toEqual({ answer: 'one' });
    expect(exact?.parentConfig).toBeUndefined();
    expect(await saver.getTuple(thread('none'))).toBeUndefined();
  });

  test('lists newest first, with a limit, before a checkpoint, and by metadata', async () => {
    const { saver } = fresh();
    let config: RunnableConfig = thread('t');
    for (const [index, id] of ['1', '2', '3'].entries()) {
      config = await saver.put(
        config,
        checkpoint(id, id),
        metadata(index, index === 0 ? 'input' : 'loop'),
      );
    }
    const ids = async (options?: Parameters<PuniBunSqliteCheckpointer['list']>[1]) => {
      const seen: string[] = [];
      for await (const tuple of saver.list(thread('t'), options)) seen.push(tuple.checkpoint.id);
      return seen;
    };

    expect(await ids()).toEqual(['3', '2', '1']);
    expect(await ids({ limit: 2 })).toEqual(['3', '2']);
    expect(await ids({ before: thread('t', '3') })).toEqual(['2', '1']);
    expect(await ids({ filter: { source: 'input' } })).toEqual(['1']);
  });

  test('keeps pending writes in task order, replacing special channels and ignoring repeats', async () => {
    const { saver } = fresh();
    const config = await saver.put(thread('t'), checkpoint('1', 'one'), metadata(0));
    await saver.putWrites(
      config,
      [
        ['answer', 'b1'],
        ['answer', 'b2'],
      ],
      'task-b',
      'b',
    );
    await saver.putWrites(config, [['answer', 'a1']], 'task-a', 'a');
    await saver.putWrites(config, [['answer', 'a1 again']], 'task-a', 'a');
    await saver.putWrites(config, [['__error__', 'first']], 'task-c', 'c');
    await saver.putWrites(config, [['__error__', 'second']], 'task-c', 'c');

    const tuple = await saver.getTuple(config);

    expect(tuple?.pendingWrites).toEqual([
      ['task-a', 'answer', 'a1'],
      ['task-b', 'answer', 'b1'],
      ['task-b', 'answer', 'b2'],
      ['task-c', '__error__', 'second'],
    ]);
  });

  test('gives back the bytes of a pending write that are not UTF-8 as they were written', async () => {
    const { saver } = fresh();
    const config = await saver.put(thread('t'), checkpoint('1', 'one'), metadata(0));
    await saver.putWrites(config, [['answer', new Uint8Array([0, 128, 255])]], 'task-a', 'a');

    const tuple = await saver.getTuple(config);
    const listed = await Array.fromAsync(saver.list(thread('t')));

    expect(tuple?.pendingWrites).toEqual([['task-a', 'answer', new Uint8Array([0, 128, 255])]]);
    expect(listed[0]?.pendingWrites).toEqual([['task-a', 'answer', new Uint8Array([0, 128, 255])]]);
  });

  test('deletes a thread and only that thread', async () => {
    const { saver } = fresh();
    await saver.put(thread('gone'), checkpoint('1', 'x'), metadata(0));
    await saver.put(thread('kept'), checkpoint('1', 'y'), metadata(0));

    await saver.deleteThread('gone');

    expect(await saver.getTuple(thread('gone'))).toBeUndefined();
    expect((await saver.getTuple(thread('kept')))?.checkpoint.channel_values).toEqual({
      answer: 'y',
    });
  });

  test('refuses a checkpoint older than version 4 by name', async () => {
    const { saver } = fresh();
    await saver.put(thread('t'), { ...checkpoint('1', 'x'), v: 3 }, metadata(0));

    await rejects(saver.getTuple(thread('t')), {
      message:
        'the checkpoint 1 of thread t is version 3, older than 4, which this checkpointer does not read',
    });
  });

  test('a LangGraph run paused in one process resumes in another from the same file', async () => {
    const { path } = fresh();
    for (const saver of open.splice(0)) saver.close();
    const script = join(import.meta.dir, 'bun-sqlite-checkpointer.resume.test-host.ts');
    const step = async (phase: string) => {
      const child = Bun.spawn(['bun', script, path, phase], { stdout: 'pipe', stderr: 'pipe' });
      const [out, err, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      if (code !== 0) throw new Error(`${phase} exited ${String(code)}: ${err}`);
      return JSON.parse(out) as unknown;
    };

    const paused = await step('start');
    const resumed = await step('resume');

    expect(paused).toEqual({ next: ['ask'], asked: 'passed?', done: ['work a', 'work b'] });
    expect(resumed).toEqual({ next: [], reply: { passed: true }, done: ['work a', 'work b'] });
  });
});
