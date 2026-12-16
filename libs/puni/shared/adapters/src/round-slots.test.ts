import { describe, expect, test } from 'bun:test';
import { rejects, throws } from 'node:assert/strict';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as roundSlots from './round-slots.repository';

const { createPerformanceLog, createProcessStopper, readProcStart } = roundSlots;

/**
 * A process in a group of its own that ignores SIGTERM, as a stubborn agent does, answered once it
 * says it ignores it.
 */
async function stubborn() {
  const child = Bun.spawn(['sh', '-c', 'trap "" TERM; echo ready; while :; do sleep 0.1; done'], {
    detached: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const reader = child.stdout.getReader();
  await reader.read();
  reader.releaseLock();
  return child;
}

describe('[p20] createProcessStopper', () => {
  test('a process that ignores SIGTERM is killed, and stop waits until it has ended', async () => {
    const stopper = createProcessStopper();
    const child = await stubborn();
    const identity = await stopper.identify(child.pid);
    expect(identity).toBeString();

    await stopper.stop(child.pid, identity ?? '');

    expect(await child.exited).toBe(137);
    expect(await stopper.identify(child.pid)).toBeUndefined();
  });

  test('a process holding the id under another identity is not signalled', async () => {
    const stopper = createProcessStopper();
    const child = await stubborn();
    try {
      await stopper.stop(child.pid, 'a process that ended long ago');

      expect(await stopper.identify(child.pid)).toBeString();
      expect(child.exitCode).toBeNull();
    } finally {
      process.kill(-child.pid, 'SIGKILL');
      await child.exited;
    }
  });
});

describe('[p20] readProcStart', () => {
  const failing = (code: string) => (): string => {
    throw Object.assign(new Error(code), { code });
  };

  test.each(['ENOENT', 'ESRCH'])(
    'a stat read that fails %s is a process that has ended',
    (code) => {
      expect(readProcStart(1, failing(code))).toBeUndefined();
    },
  );

  test('any other read failure is thrown', () => {
    throws(() => readProcStart(1, failing('EACCES')), /^Error: EACCES$/u);
  });
});

describe('[p10] createPerformanceLog', () => {
  test('failure text in a line is stored as [redacted]', async () => {
    const state = mkdtempSync(join(tmpdir(), 'puni-performance-log-'));
    const saved = process.env['PUNI_STATE_HOME'];
    process.env['PUNI_STATE_HOME'] = state;
    const githubToken = `${['gh', 'p_'].join('')}${'a1B2'.repeat(9)}`;
    try {
      await createPerformanceLog().append({
        event: 'ended',
        outcome: { kind: 'failed', reason: `claude: ${githubToken}` },
        stderr: githubToken,
      });

      const line = readFileSync(join(state, 'rounds.jsonl'), 'utf8');
      expect(line).not.toContain(githubToken);
      expect(JSON.parse(line)).toEqual({
        event: 'ended',
        outcome: { kind: 'failed', reason: 'claude: [redacted]' },
        stderr: '[redacted]',
      });
    } finally {
      if (saved === undefined) Reflect.deleteProperty(process.env, 'PUNI_STATE_HOME');
      else process.env['PUNI_STATE_HOME'] = saved;
      rmSync(state, { recursive: true, force: true });
    }
  });
});

const bootstrap = join(import.meta.dir, '../../../../../scripts/ci.ts');
const repository = join(import.meta.dir, 'round-slots.repository.ts');
const processRepository = join(import.meta.dir, 'agent-processes.repository.ts');

function provision(directory: string) {
  expect(roundSlots.heavyAdmissionAt).toBeFunction();
  const installation = Bun.spawnSync([
    process.execPath,
    bootstrap,
    'provision-admission',
    directory,
  ]);
  expect(installation.stderr.toString()).toBe('');
  expect(installation.exitCode).toBe(0);
  expect(statSync(join(directory, 'identity')).mode & 0o777).toBe(0o644);
  return roundSlots.heavyAdmissionAt(directory);
}

const first = { run: 'control', holder: 'launcher', generation: 1, request: 'gate' };
const waiting = { signal: new AbortController().signal };

function startWorker(directory: string, run: string, task: string) {
  const home = join(directory, run);
  return Bun.spawn(
    [
      process.execPath,
      '-e',
      `
    import { heavyAdmissionAt } from ${JSON.stringify(repository)};
    import { checkedEnvironment } from ${JSON.stringify(processRepository)};
    import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
    const directory = ${JSON.stringify(directory)};
    const run = ${JSON.stringify(run)};
    const slots = heavyAdmissionAt(directory);
    const waiting = { signal: new AbortController().signal };
    const request = ${JSON.stringify(first)};
    ${task}
  `,
    ],
    {
      detached: true,
      env: {
        ...process.env,
        PUNI_STATE_HOME: home,
        PUNI_CONFIG_HOME: home,
        XDG_STATE_HOME: home,
        XDG_CONFIG_HOME: home,
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    },
  );
}

async function waitForFile(path: string, child: ReturnType<typeof startWorker>) {
  const deadline = Date.now() + 4000;
  while (!existsSync(path)) {
    if (child.exitCode !== null) throw new Error(await new Response(child.stderr).text());
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${path}`);
    await Bun.sleep(10);
  }
}

test('[p20] gates and VM tests rotate one host grant among waiting runs', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'puni-rotate-'));
  const directory = join(scratch, 'store');
  const children: ReturnType<typeof startWorker>[] = [];
  try {
    const admission = provision(directory);
    await admission.acquire(first, waiting);
    for (const run of ['a', 'b', 'c']) {
      const child = startWorker(
        directory,
        run,
        `
        await Promise.all(['gate', 'vm'].map(async (name) => {
          const job = { ...request, run, request: name };
          const grant = slots.acquire(job, waiting);
          if (name === 'vm') writeFileSync(directory + '/' + run, '');
          await grant;
          mkdirSync(directory + '/occupied');
          appendFileSync(directory + '/order', run + '-' + name + '\\n');
          await Bun.sleep(20);
          rmSync(directory + '/occupied', { recursive: true });
          slots.release(job);
        }));
      `,
      );
      children.push(child);
      await waitForFile(join(directory, run), child);
    }
    admission.release(first);
    for (const child of children) {
      expect(await child.exited).toBe(0);
    }
    expect(readFileSync(join(directory, 'order'), 'utf8').trim().split('\n')).toEqual([
      'a-gate',
      'b-gate',
      'c-gate',
      'a-vm',
      'b-vm',
      'c-vm',
    ]);
  } finally {
    for (const child of children) child.kill();
    await Promise.all(children.map((child) => child.exited));
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('[p20] cancellation and dead-owner recovery preserve the single host grant', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'puni-reclaim-'));
  const directory = join(scratch, 'store');
  let orphan: number | undefined;
  try {
    const slots = provision(directory);
    const db = join(directory, 'heavy.sqlite');
    renameSync(db, db + '.installed');
    await rejects(slots.acquire(first, waiting), /ENOENT/u);
    symlinkSync(db, db);
    await rejects(slots.acquire(first, waiting), /ELOOP/u);
    rmSync(db);
    copyFileSync(db + '.installed', db);
    await rejects(slots.acquire(first, waiting), /identity/u);
    renameSync(db + '.installed', db);
    const identity = readFileSync(join(directory, 'identity'), 'utf8');
    writeFileSync(join(directory, 'identity'), identity.trim() + '-wrong');
    await rejects(slots.acquire(first, waiting), /identity/u);
    writeFileSync(join(directory, 'identity'), identity);

    const child = startWorker(
      directory,
      'owner',
      `
      const reference = await slots.acquire(request, waiting);
      const env = checkedEnvironment({ ...process.env, PUNI_HEAVY_DELEGATION: reference });
      const cmd = [process.execPath,'-e', ${JSON.stringify(`
        import { heavyAdmissionAt } from ${JSON.stringify(repository)};
        import { existsSync, writeFileSync } from 'node:fs';
        const directory = ${JSON.stringify(directory)};
        while (!existsSync(directory + '/bound')) await Bun.sleep(5);
        const grant = heavyAdmissionAt(directory).delegatedRequest(process.env.PUNI_HEAVY_DELEGATION);
        if (grant.run !== ${JSON.stringify(first.run)} || grant.generation !== 1) throw new Error('wrong delegated request');
        writeFileSync(directory + '/verified', String(process.pid));
        await Bun.sleep(15000);
      `)}];
      const delegate = Bun.spawn(cmd,{env, detached:true, stdio:['ignore','ignore','inherit']});
      slots.delegate(request, delegate.pid);
      writeFileSync(directory + '/bound', reference);
      while (!existsSync(directory + '/verified')) await Bun.sleep(5);
      process.kill(delegate.pid, 'SIGSTOP');
      writeFileSync(directory + '/stopped', '');
      await Bun.sleep(15000);
    `,
    );
    try {
      await waitForFile(join(directory, 'stopped'), child);
      orphan = Number(readFileSync(join(directory, 'verified'), 'utf8'));
      throws(() => {
        slots.delegatedRequest(readFileSync(join(directory, 'bound'), 'utf8'));
      }, /delegate/u);
      throws(() => {
        slots.renew(first);
      }, /own/u);
      child.kill('SIGKILL');
      await child.exited;
      const next = { ...first, run: 'next' };
      const cancel = new AbortController();
      const queued = slots.acquire(next, { signal: cancel.signal });
      await Bun.sleep(75);
      cancel.abort();
      await rejects(queued, /abort/iu);
      await rejects(slots.acquire(next, waiting), /stale/u);
      process.kill(orphan, 'SIGKILL');
      orphan = undefined;
      const successor = { ...first, generation: 2 };
      await slots.acquire({ ...next, generation: 2 }, waiting);
      slots.release({ ...next, generation: 2 });
      await slots.acquire(successor, waiting);
      throws(() => {
        slots.release(first);
      }, /generation/u);
      slots.renew(successor);
      slots.release(successor);
    } finally {
      child.kill('SIGKILL');
      await child.exited;
    }
  } finally {
    if (orphan !== undefined) process.kill(orphan, 'SIGKILL');
    rmSync(scratch, { recursive: true, force: true });
  }
});
