import { describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PuniServiceCallDefective, PuniServiceCallRefused } from '@puni-monorepo/shared-service';
import type {
  PuniAttachedSession,
  PuniAttachedSessions,
  PuniProcessOutcome,
  PuniProcessRunner,
  PuniTimers,
} from '@puni-monorepo/shared-ports';
import type { PuniNodeInventoryResource, PuniOpsNode } from '../contract';
import { PuniNodeUnknown } from '../failures';
import { quoteForPosixShell } from '../nodes';

/** The feature and its session resource, imported here so that their absence fails these tests. */
async function loadModules() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createK9sSessions } = await import('./k9s.feature');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createK9sSession } = await import('./k9s-session.resource');
  return { createK9sSessions, createK9sSession };
}

/** In milliseconds: room for a child Bun process to start, be signalled and clean up. */
const processCaseLimit = 30_000;

const root = '/w/demo';
const runtime = '/run/user/1000';
const testVmsDirectory = '/home/o/.local/state/puni/test-vms';

const alpha: PuniOpsNode = {
  name: 'alpha',
  ssh: 'alpha-alias',
  roles: ['k3s-server'],
  type: 'plat',
};
const testVm: PuniOpsNode = {
  name: 't1plat1',
  ssh: 't1plat1',
  roles: [],
  type: 'plat',
  test: true,
};

/** A key that is in the node's kubeconfig and must never reach a line puni writes. */
const secretKey = 'U0VDUkVULUtFWQ==';

const k3sYaml = `apiVersion: v1
clusters:
- cluster:
    certificate-authority-data: Q0VSVA==
    server: https://127.0.0.1:6443
  name: default
contexts:
- context:
    cluster: default
    user: default
  name: default
current-context: default
kind: Config
users:
- name: default
  user:
    client-certificate-data: Q0VSVC1VU0VS
    client-key-data: ${secretKey}
`;

type Label = 'master' | 'sudo' | 'read' | 'exit' | 'check';

/** What a captured step answers in a case: an outcome, or `hang` until it is aborted. */
type Answer = PuniProcessOutcome | 'hang';

type Fault = 'directory' | 'write' | 'remove-file' | 'remove-directory';

type Child = 'exits' | 'unstarted' | 'waits' | 'ignores-term';

interface Scenario {
  readonly nodes?: readonly PuniOpsNode[];
  readonly tools?: readonly string[];
  readonly runtimeDirectory?: string;
  readonly heldPorts?: readonly number[];
  readonly answers?: Partial<Record<Exclude<Label, 'check'>, Answer>>;
  /** The answers of `-O check` in turn; the last repeats. */
  readonly checks?: readonly (Answer | 'alive' | 'absent')[];
  readonly faults?: readonly Fault[];
  readonly child?: Child;
  readonly childExit?: number;
  /** The step during which a signal arrives, or `child` once the child runs. */
  readonly signalAt?: { readonly step: Label | 'child'; readonly signal: string };
}

const exited = (exitCode: number | null, stdout = '', stderr = ''): PuniProcessOutcome => ({
  kind: 'exited',
  exitCode,
  stdout,
  stderr,
});

const checkAnswers: Readonly<Record<'alive' | 'absent', PuniProcessOutcome>> = {
  alive: exited(0, '', 'Master running (pid=4242)\r\n'),
  absent: exited(255, '', 'Control socket connect(/x/control): No such file or directory\r\n'),
};

function labelOf(argv: readonly string[]): Label {
  if (argv.includes('-M')) return 'master';
  const operation = argv[argv.indexOf('-O') + 1];
  if (argv.includes('-O') && (operation === 'exit' || operation === 'check')) return operation;
  return argv.includes(quoteForPosixShell('cat')) ? 'read' : 'sudo';
}

/** A process table holding `ports` on loopback, as /proc/net/tcp lists them. */
function socketTable(ports: readonly number[]): string {
  const rows = ports.map(
    (port, index) =>
      `   ${String(index)}: 0100007F:${port.toString(16).toUpperCase()} 00000000:0000 0A`,
  );
  return ['  sl  local_address rem_address   st', ...rows].join('\n');
}

/** What the fault table observes of one failing boundary. */
interface PuniBoundaryOutcome {
  readonly opened: boolean;
  readonly closed: boolean;
  readonly directory: 'never made' | 'removed' | 'kept';
  /** A part of the failure's message, or empty where the session ends with exit 0. */
  readonly says: string;
}

type Ending =
  { readonly exitCode: number } | { readonly refused: string } | { readonly defective: string };

/** Opens a session against fakes of every port, recording each act in `events` in order. */
async function openSession(scenario: Scenario, input: Record<string, unknown>) {
  const { createK9sSessions, createK9sSession } = await loadModules();
  const events: string[] = [];
  const ran: (readonly string[])[] = [];
  const started: { readonly argv: readonly string[]; readonly cwd: string }[] = [];
  const files = new Map<string, string>();
  const delays: number[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const faults = new Set(scenario.faults ?? []);
  const tools = new Set(scenario.tools ?? ['ssh', 'k9s']);
  let checksAnswered = 0;
  let announce: (signal: string) => void = () => undefined;
  let noted: string | undefined;
  const whenNoted = new Promise<string>((resolveNoted) => {
    announce = resolveNoted;
  });
  const note = (signal: string) => {
    if (noted !== undefined) return;
    noted = signal;
    events.push(`signal ${signal}`);
    announce(signal);
  };

  const processRunner: PuniProcessRunner = {
    run: () => {
      throw new Error('a k9s session runs nothing synchronously');
    },
    runAttached: () => {
      throw new Error('a k9s session starts its child through the attached sessions');
    },
    runAwaited(argv, { signal }) {
      ran.push(argv);
      const label = labelOf(argv);
      events.push(label);
      let answer: Answer | 'alive' | 'absent';
      if (label === 'check') {
        const checks = scenario.checks ?? ['absent'];
        answer = checks[Math.min(checksAnswered, checks.length - 1)] ?? 'absent';
        checksAnswered += 1;
      } else {
        answer = scenario.answers?.[label] ?? (label === 'read' ? exited(0, k3sYaml) : exited(0));
      }
      if (scenario.signalAt?.step === label) note(scenario.signalAt.signal);
      if (answer === 'alive' || answer === 'absent') return Promise.resolve(checkAnswers[answer]);
      if (answer !== 'hang') return Promise.resolve(answer);
      return new Promise((resolveRun) => {
        signal?.addEventListener('abort', () => {
          events.push(`aborted ${label}`);
          resolveRun(exited(null));
        });
      });
    },
  };

  const startChild = (argv: readonly string[]): PuniAttachedSession => {
    const child = scenario.child ?? 'exits';
    if (child === 'unstarted') return { kind: 'unstarted', reason: `${argv[0] ?? ''}: not found` };
    let end: (code: number) => void = () => undefined;
    const ended = new Promise<number>((resolveEnded) => {
      end = resolveEnded;
    });
    if (child === 'exits') end(scenario.childExit ?? 0);
    if (scenario.signalAt?.step === 'child') {
      const { signal } = scenario.signalAt;
      queueMicrotask(() => {
        note(signal);
      });
    }
    return {
      kind: 'started',
      exited: ended,
      stop(graceMs) {
        events.push(`stop ${String(graceMs)}`);
        // One that ignores SIGTERM ends by the SIGKILL after the grace; the rest by the SIGTERM.
        end(child === 'ignores-term' ? 137 : 143);
        return ended;
      },
    };
  };

  const attachedSessions: PuniAttachedSessions = {
    startAttached(argv, { cwd }) {
      events.push(`start ${argv[0] ?? ''}`);
      started.push({ argv, cwd });
      return startChild(argv);
    },
    guardSignals() {
      events.push('guard');
      return {
        noted: () => noted,
        whenNoted,
        release: () => {
          events.push('release');
        },
      };
    },
    which: (tool) => (tools.has(tool) ? `/usr/bin/${tool}` : undefined),
    temporaryBase: (variables) => variables['XDG_RUNTIME_DIR'] ?? '/tmp',
    makePrivateDirectory(base) {
      events.push('mkdir');
      if (faults.has('directory')) throw new Error(`EACCES: permission denied, mkdtemp '${base}'`);
      return `${base}/puni-1`;
    },
    writePrivateFile(path, text) {
      events.push('write kubeconfig');
      if (faults.has('write')) {
        files.set(path, text.slice(0, 10));
        throw new Error(`ENOSPC: no space left on device, write '${path}'`);
      }
      files.set(path, text);
    },
    removePrivateFile(path) {
      events.push('remove kubeconfig');
      if (faults.has('remove-file')) throw new Error(`EPERM: operation not permitted, '${path}'`);
      files.delete(path);
    },
    removeDirectory(path) {
      events.push('remove directory');
      if (faults.has('remove-directory')) {
        throw new Error(`EBUSY: resource busy or locked, '${path}'`);
      }
    },
    writeStdout(text) {
      events.push('stdout');
      stdout.push(text);
    },
    writeStderr(text) {
      events.push('stderr');
      stderr.push(text);
    },
  };

  const timers: PuniTimers = {
    every: () => {
      throw new Error('a k9s session repeats nothing');
    },
    after(delayMs, call) {
      delays.push(delayMs);
      const timer = setTimeout(call, 0);
      return {
        stop: () => {
          clearTimeout(timer);
        },
      };
    },
  };

  const nodes = scenario.nodes ?? [alpha];
  const nodeInventory: PuniNodeInventoryResource = {
    list: () => nodes,
    listTestVms: () => [testVm],
    find(_files, name) {
      const found = nodes.find((node) => node.name === name);
      if (found !== undefined) return found;
      throw new PuniNodeUnknown({ details: { name, known: nodes.map((node) => node.name) } });
    },
    findByRole: () => {
      throw new Error('a k9s session chooses among the listed nodes itself');
    },
    findTestVm(directory, name) {
      expect(directory).toBe(testVmsDirectory);
      if (name === testVm.name) return testVm;
      throw new PuniNodeUnknown({ details: { name, known: [testVm.name] } });
    },
  };

  const sessions = createK9sSessions({
    k9sSession: createK9sSession({
      attachedSessions,
      timers,
      fileSystem: {
        exists: (path) => path === '/proc/net/tcp',
        readText: () => socketTable(scenario.heldPorts ?? []),
      },
      ambientEnvironment: {
        variables: () => ({ XDG_RUNTIME_DIR: scenario.runtimeDirectory ?? runtime }),
      },
      processRunner,
    }),
    nodeInventory,
    testVms: { directory: () => testVmsDirectory } as never,
    checkoutRegistry: {
      locate: () => ({ root, type: 'system-state' }),
      resolve: () => ({ root: '/w/demo-records', type: 'system-records' }),
    } as never,
    checkoutFiles: { open: () => ({}) } as never,
  });

  let ending: Ending;
  try {
    const { output } = await sessions.run({
      input: { readOnly: false, write: false, kubeconfigOnly: false, ...input },
      env: { workspace: { root } } as never,
    });
    const { exitCode } = output;
    ending = { exitCode };
  } catch (caught) {
    if (caught instanceof PuniServiceCallRefused) ending = { refused: caught.message };
    else if (caught instanceof PuniServiceCallDefective) ending = { defective: caught.message };
    else throw caught;
  }
  const directory = `${scenario.runtimeDirectory ?? runtime}/puni-1`;
  return { ending, events, ran, started, files, delays, stdout, stderr, directory };
}

function messageOf(ending: Ending): string {
  if ('refused' in ending) return ending.refused;
  if ('defective' in ending) return ending.defective;
  return '';
}

/** `ssh -S SOCKET -O exit DESTINATION`, each word quoted for a POSIX shell. */
function closeCommand(directory: string, destination: readonly string[]): string {
  return ['ssh', '-S', `${directory}/control`, '-O', 'exit', ...destination]
    .map(quoteForPosixShell)
    .join(' ');
}

/** The words a POSIX shell reads `command` as, by running it with `set --`. */
function wordsOf(command: string): readonly string[] {
  const shell = Bun.spawnSync(['sh', '-c', `set -- ${command}; printf '%s\\0' "$@"`]);
  return shell.stdout.toString().split('\0').slice(0, -1);
}

/** The fake `ssh` and `k9s` of the integration cases, first on PATH, and where they leave marks. */
function scratchHost({
  hang,
  masterLeavesHolder = false,
}: {
  readonly hang: 'query' | 'k9s';
  /** The master start leaves a background process holding its output, as a jump host's proxy does. */
  readonly masterLeavesHolder?: boolean;
}) {
  const scratch = mkdtempSync(join(tmpdir(), 'puni-k9s-test-'));
  const bin = join(scratch, 'bin');
  const runtimeDirectory = join(scratch, 'runtime');
  mkdirSync(bin);
  mkdirSync(runtimeDirectory, { mode: 0o700 });
  const log = join(scratch, 'ssh.log');
  const ready = join(scratch, 'ready');
  const holder = join(scratch, 'holder.pid');
  const kubeconfig = k3sYaml.replaceAll("'", '');
  writeFileSync(
    join(bin, 'ssh'),
    [
      '#!/bin/sh',
      `printf '%s\\n' "$*" >> '${log}'`,
      'socket=; previous=',
      'for word in "$@"; do [ "$previous" = -S ] && socket=$word; previous=$word; done',
      'case " $* " in',
      masterLeavesHolder
        ? `  *" -M "*) : > "$socket.up"; sleep 60 & echo $! > '${holder}'; exit 0 ;;`
        : `  *" -M "*) : > "$socket.up"; exit 0 ;;`,
      `  *" -O exit "*) rm -f "$socket.up"; exit 0 ;;`,
      `  *" -O check "*) [ -e "$socket.up" ] && exit 0; echo "Control socket connect($socket): No such file or directory" >&2; exit 255 ;;`,
      hang === 'query'
        ? `  *"'cat'"*) : > '${ready}'; while :; do sleep 0.1; done ;;`
        : `  *"'cat'"*) printf '%s' '${kubeconfig}'; exit 0 ;;`,
      '  *) exit 0 ;;',
      'esac',
      '',
    ].join('\n'),
  );
  writeFileSync(
    join(bin, 'k9s'),
    ['#!/bin/sh', "trap '' TERM", `: > '${ready}'`, 'while :; do sleep 0.1; done', ''].join('\n'),
  );
  chmodSync(join(bin, 'ssh'), 0o755);
  chmodSync(join(bin, 'k9s'), 0o755);
  return { scratch, bin, runtimeDirectory, log, ready, holder };
}

/** Ends the background process a fake master start left, if it left one. */
function stopHolder(holder: string): void {
  if (!existsSync(holder)) return;
  try {
    process.kill(Number(readFileSync(holder, 'utf8').trim()), 'SIGKILL');
  } catch {
    // Already gone.
  }
}

/**
 * Runs a session in a child Bun process on the real adapters, the fakes first on PATH, and sends
 * SIGTERM to that process alone once the step that hangs has started.
 */
async function runSignalledSession({
  hang,
  masterLeavesHolder = false,
}: {
  readonly hang: 'query' | 'k9s';
  readonly masterLeavesHolder?: boolean;
}) {
  const host = scratchHost({ hang, masterLeavesHolder });
  const adapters = resolve(import.meta.dir, '../../../../shared/adapters/src');
  const script = [
    `const { createK9sSessions } = await import(${JSON.stringify(join(import.meta.dir, 'k9s.feature.ts'))});`,
    `const { createK9sSession } = await import(${JSON.stringify(join(import.meta.dir, 'k9s-session.resource.ts'))});`,
    `const { createBunAttachedSessions } = await import(${JSON.stringify(join(adapters, 'bun-attached-sessions.repository.ts'))});`,
    `const { createBunProcessRunner } = await import(${JSON.stringify(join(adapters, 'bun-process-runner.repository.ts'))});`,
    `const { createSystemTimers } = await import(${JSON.stringify(join(adapters, 'system-timers.repository.ts'))});`,
    `const { createNodeFileSystem } = await import(${JSON.stringify(join(adapters, 'node-file-system.repository.ts'))});`,
    `const node = ${JSON.stringify(alpha)};`,
    'const sessions = createK9sSessions({',
    '  k9sSession: createK9sSession({',
    '    attachedSessions: createBunAttachedSessions(),',
    '    timers: createSystemTimers(),',
    '    fileSystem: createNodeFileSystem(),',
    '    ambientEnvironment: { variables: () => ({ XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR }) },',
    '    processRunner: createBunProcessRunner(),',
    '  }),',
    '  nodeInventory: { find: () => node, list: () => [node] },',
    '  testVms: {},',
    "  checkoutRegistry: { locate: () => ({}), resolve: () => ({ root: '/', type: 'system-records' }) },",
    '  checkoutFiles: { open: () => ({}) },',
    '});',
    "const input = { node: 'alpha', readOnly: false, write: false, kubeconfigOnly: false };",
    'const { output } = await sessions.run({ input, env: { workspace: { root: process.cwd() } } });',
    'process.stdout.write(JSON.stringify(output));',
  ].join('\n');
  try {
    const child = Bun.spawn([process.execPath, '-e', script], {
      cwd: resolve(import.meta.dir, '../../../../../..'),
      env: {
        ...process.env,
        PATH: `${host.bin}:${process.env['PATH'] ?? ''}`,
        XDG_RUNTIME_DIR: host.runtimeDirectory,
      },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const began = performance.now();
    while (!existsSync(host.ready) && performance.now() - began < processCaseLimit / 2) {
      await Bun.sleep(20);
    }
    expect(existsSync(host.ready)).toBeTrue();
    child.kill('SIGTERM');
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return {
      stdout,
      stderr,
      code,
      seconds: (performance.now() - began) / 1000,
      sshCalls: readFileSync(host.log, 'utf8').trim().split('\n'),
      left: readdirSync(host.runtimeDirectory),
    };
  } finally {
    stopHolder(host.holder);
    rmSync(host.scratch, { recursive: true, force: true });
  }
}

/**
 * Runs `argv` through the session's runCaptured with an output file on the real adapters in a child Bun process, and
 * returns its outcome, how long it took, and whether its output file is left.
 */
async function runCapturedToFileOnRealAdapters(argv: readonly string[], outputFile: string) {
  const adapters = resolve(import.meta.dir, '../../../../shared/adapters/src');
  const script = [
    `const { createK9sSession } = await import(${JSON.stringify(join(import.meta.dir, 'k9s-session.resource.ts'))});`,
    `const { createBunAttachedSessions } = await import(${JSON.stringify(join(adapters, 'bun-attached-sessions.repository.ts'))});`,
    `const { createBunProcessRunner } = await import(${JSON.stringify(join(adapters, 'bun-process-runner.repository.ts'))});`,
    `const { createSystemTimers } = await import(${JSON.stringify(join(adapters, 'system-timers.repository.ts'))});`,
    `const { createNodeFileSystem } = await import(${JSON.stringify(join(adapters, 'node-file-system.repository.ts'))});`,
    'const session = createK9sSession({',
    '  attachedSessions: createBunAttachedSessions(),',
    '  timers: createSystemTimers(),',
    '  fileSystem: createNodeFileSystem(),',
    '  ambientEnvironment: { variables: () => ({}) },',
    '  processRunner: createBunProcessRunner(),',
    '});',
    'const began = performance.now();',
    `const outcome = await session.runCaptured(${JSON.stringify(argv)}, { cwd: '/', signal: new AbortController().signal, outputFile: ${JSON.stringify(outputFile)} });`,
    'process.stdout.write(JSON.stringify({ outcome, seconds: (performance.now() - began) / 1000 }));',
  ].join('\n');
  const child = Bun.spawn([process.execPath, '-e', script], {
    cwd: resolve(import.meta.dir, '../../../../../..'),
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const [stdout] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  const { outcome, seconds } = JSON.parse(stdout) as {
    readonly outcome: PuniProcessOutcome;
    readonly seconds: number;
  };
  return { outcome, seconds, left: existsSync(outputFile) };
}

/** The master start as the session runs it: through a shell that `exec`s it with its output in a file. */
const master = (
  directory: string,
  destination: readonly string[],
  port = 20000,
): readonly string[] => [
  'sh',
  '-c',
  expect.any(String) as string,
  'sh',
  `${directory}/master.log`,
  'ssh',
  '-f',
  '-N',
  '-M',
  '-S',
  `${directory}/control`,
  '-o',
  'ExitOnForwardFailure=yes',
  '-o',
  'ServerAliveInterval=30',
  '-L',
  `127.0.0.1:${String(port)}:127.0.0.1:6443`,
  ...destination,
];

const query = (directory: string, destination: readonly string[], command: readonly string[]) => [
  'ssh',
  '-S',
  `${directory}/control`,
  ...destination,
  '--',
  ...command.map(quoteForPosixShell),
];

const control = (directory: string, destination: readonly string[], operation: string) => [
  'ssh',
  '-S',
  `${directory}/control`,
  '-O',
  operation,
  ...destination,
];

describe('[p20] puni dash ops k9s', () => {
  test('k9s: a real node opens k9s read-only through the master and cleans up after it exits', async () => {
    const run = await openSession({}, { node: 'alpha' });
    const directory = `${runtime}/puni-1`;
    const kubeconfig = `${directory}/kubeconfig`;

    expect(run.ending).toEqual({ exitCode: 0 });
    expect(run.ran).toEqual([
      master(directory, ['alpha-alias']),
      query(directory, ['alpha-alias'], ['sudo', '-n', 'true']),
      query(directory, ['alpha-alias'], ['sudo', '-n', 'cat', '/etc/rancher/k3s/k3s.yaml']),
      control(directory, ['alpha-alias'], 'exit'),
      control(directory, ['alpha-alias'], 'check'),
    ]);
    expect(run.started).toEqual([
      { argv: ['k9s', '--kubeconfig', kubeconfig, '--readonly'], cwd: root },
    ]);
    expect(run.events).toEqual([
      'guard',
      'mkdir',
      'master',
      'sudo',
      'read',
      'write kubeconfig',
      'start k9s',
      'remove kubeconfig',
      'exit',
      'check',
      'remove directory',
      'release',
    ]);
    // Each control call of the cleanup is bounded; nothing else waits.
    expect(run.delays).toEqual([3000, 3000]);
    expect(run.files.size).toBe(0);
    expect([...run.stdout, ...run.stderr]).toEqual([]);
  });

  test("k9s: a test VM opens writable through the test VMs' ssh_config", async () => {
    const destination = ['-F', `${testVmsDirectory}/ssh_config`, 't1plat1'];
    const directory = `${runtime}/puni-1`;
    const run = await openSession({}, { testVm: 't1plat1' });

    expect(run.ending).toEqual({ exitCode: 0 });
    expect(run.ran[0]).toEqual(master(directory, destination));
    expect(run.ran.at(-1)).toEqual(control(directory, destination, 'check'));
    expect(run.started.map(({ argv }) => argv)).toEqual([
      ['k9s', '--kubeconfig', `${directory}/kubeconfig`],
    ]);

    const unknown = await openSession({}, { testVm: 't9nope1' });
    expect(unknown.ending).toEqual({ refused: 'no node named t9nope1; the nodes are t1plat1' });
    expect(unknown.ran).toEqual([]);
  });

  test('k9s: --write and --read-only change the default and cannot be combined', async () => {
    const k9sOf = async (input: Record<string, unknown>) =>
      (await openSession({}, input)).started.map(({ argv }) => argv.slice(3));

    expect(await k9sOf({ node: 'alpha' })).toEqual([['--readonly']]);
    expect(await k9sOf({ node: 'alpha', write: true })).toEqual([[]]);
    expect(await k9sOf({ node: 'alpha', readOnly: true })).toEqual([['--readonly']]);
    expect(await k9sOf({ testVm: 't1plat1' })).toEqual([[]]);
    expect(await k9sOf({ testVm: 't1plat1', readOnly: true })).toEqual([['--readonly']]);
    expect(await k9sOf({ testVm: 't1plat1', write: true })).toEqual([[]]);

    const both = await openSession({}, { node: 'alpha', readOnly: true, write: true });
    expect(both.ending).toEqual({ refused: '--read-only and --write cannot both be given' });
    expect(both.events).toEqual(['guard', 'release']);
  });

  test('k9s: NODE with --test-vm is refused before any ssh runs', async () => {
    const run = await openSession({}, { node: 'alpha', testVm: 't1plat1' });

    expect(run.ending).toEqual({
      refused:
        'name the node either as NODE (alpha), from the records, or as --test-vm t1plat1, from the test VMs, not both',
    });
    expect(run.ran).toEqual([]);
    expect(run.events).toEqual(['guard', 'release']);
  });

  test('k9s: without NODE the k3s-server holder is chosen, then the single plat node, else a refusal naming both', async () => {
    const node = (name: string, roles: readonly string[], type: 'plat' | 'bast') => ({
      name,
      ssh: `${name}-alias`,
      roles,
      type,
    });
    const chosen = async (nodes: readonly PuniOpsNode[]) => {
      const run = await openSession({ nodes }, {});
      return 'exitCode' in run.ending ? run.ran[0]?.at(-1) : run.ending;
    };

    expect(
      await chosen([
        node('p1', [], 'plat'),
        node('s1', ['k3s-server'], 'bast'),
        node('p2', [], 'plat'),
      ]),
    ).toBe('s1-alias');
    expect(await chosen([node('b1', [], 'bast'), node('p1', [], 'plat')])).toBe('p1-alias');
    expect(
      await chosen([
        node('s1', ['k3s-server'], 'plat'),
        node('s2', ['k3s-server'], 'plat'),
        node('b1', [], 'bast'),
      ]),
    ).toEqual({
      refused:
        'no NODE was named, and neither one node holds k3s-server (s1, s2) nor one node is of type plat (s1, s2); name the node: puni dash ops k9s NODE',
    });
    expect(await chosen([node('b1', [], 'bast')])).toEqual({
      refused:
        'no NODE was named, and neither one node holds k3s-server (none does) nor one node is of type plat (none is); name the node: puni dash ops k9s NODE',
    });
  });

  test('k9s: missing k9s is refused before any ssh runs, unless --kubeconfig-only', async () => {
    const run = await openSession({ tools: ['ssh'] }, { node: 'alpha' });

    expect(run.ending).toEqual({
      refused: 'k9s is not on PATH: install it as https://k9scli.io/topics/install/ says',
    });
    expect(run.events).toEqual(['guard', 'release']);

    const only = await openSession({ tools: ['ssh'] }, { node: 'alpha', kubeconfigOnly: true });
    expect(only.ending).toEqual({ exitCode: 0 });
    expect(only.started.map(({ argv }) => argv[0])).toEqual(['ssh']);
  });

  test('k9s: --kubeconfig-only writes only the shell-quoted export line on stdout before it holds', async () => {
    const runtimeDirectory = "/tmp/it's a runtime";
    const directory = `${runtimeDirectory}/puni-1`;
    const run = await openSession({ runtimeDirectory }, { node: 'alpha', kubeconfigOnly: true });

    expect(run.ending).toEqual({ exitCode: 0 });
    expect(run.stdout).toEqual([`export KUBECONFIG='/tmp/it'\\''s a runtime/puni-1/kubeconfig'\n`]);
    const exported = Bun.spawnSync(['sh', '-c', `${run.stdout.join('')}printf %s "$KUBECONFIG"`]);
    expect(exported.stdout.toString()).toBe(`${directory}/kubeconfig`);
    expect(run.stderr.join('')).toContain("alpha's k3s API through 127.0.0.1:20000");
    expect(run.started).toEqual([
      {
        argv: [
          'ssh',
          '-S',
          `${directory}/control`,
          '-tt',
          'alpha-alias',
          '--',
          ...['sh', '-c', "trap 'exit 0' INT HUP TERM; while :; do sleep 1; done"].map(
            quoteForPosixShell,
          ),
        ],
        cwd: root,
      },
    ]);
    expect(run.events.slice(run.events.indexOf('write kubeconfig'))).toEqual([
      'write kubeconfig',
      'stdout',
      'stderr',
      'start ssh',
      'remove kubeconfig',
      'exit',
      'check',
      'remove directory',
      'release',
    ]);
    expect([...run.stdout, ...run.stderr].join('')).not.toContain(secretKey);
  });

  test('k9s: a refused sudo closes the master and names the fix without printing the kubeconfig', async () => {
    const run = await openSession(
      { answers: { sudo: exited(1, '', 'sudo: a password is required\n') } },
      { node: 'alpha' },
    );

    expect(run.ending).toEqual({
      refused:
        'sudo on alpha exited 1 without a password (sudo: a password is required), and the kubeconfig takes sudo to read; give the SSH user passwordless sudo on the node, which converge, asking for no password, needs too',
    });
    expect(run.events).toEqual([
      'guard',
      'mkdir',
      'master',
      'sudo',
      'exit',
      'check',
      'remove directory',
      'release',
    ]);
    expect([...run.stdout, ...run.stderr]).toEqual([]);
    expect(messageOf(run.ending)).not.toContain(secretKey);
  });

  test('k9s: every failing boundary leaves the master closed and the directory removed, or kept with the close command named', async () => {
    const boundaries: readonly (readonly [string, Scenario, PuniBoundaryOutcome])[] = [
      [
        'private directory',
        { faults: ['directory'] },
        { opened: false, closed: false, directory: 'never made', says: 'EACCES' },
      ],
      [
        'removePrivateFile',
        { faults: ['remove-file'] },
        { opened: true, closed: true, directory: 'removed', says: 'removing the kubeconfig' },
      ],
      [
        'master start, unstarted',
        { answers: { master: { kind: 'unstarted', reason: 'ssh: not found' } } },
        { opened: true, closed: true, directory: 'removed', says: 'ssh could not start' },
      ],
      [
        'master start, non-zero',
        { answers: { master: exited(255, '', 'ssh: connect to host alpha port 22: timed out\n') } },
        { opened: true, closed: true, directory: 'removed', says: 'ssh to alpha exited 255' },
      ],
      [
        'query, unstarted',
        { answers: { read: { kind: 'unstarted', reason: 'ssh: not found' } } },
        { opened: true, closed: true, directory: 'removed', says: 'ssh could not start' },
      ],
      [
        'query, non-zero',
        {
          answers: {
            read: exited(1, '', 'cat: /etc/rancher/k3s/k3s.yaml: No such file or directory\n'),
          },
        },
        { opened: true, closed: true, directory: 'removed', says: 'runs no k3s server' },
      ],
      [
        'query, aborted',
        { answers: { read: exited(null) } },
        { opened: true, closed: true, directory: 'removed', says: 'was stopped by a signal' },
      ],
      [
        'rewrite',
        { answers: { read: exited(0, 'clusters: [unclosed') } },
        { opened: true, closed: true, directory: 'removed', says: 'the kubeconfig is not YAML' },
      ],
      [
        'file write',
        { faults: ['write'] },
        { opened: true, closed: true, directory: 'removed', says: 'ENOSPC' },
      ],
      [
        'child start, unstarted',
        { child: 'unstarted' },
        { opened: true, closed: true, directory: 'removed', says: 'k9s could not start' },
      ],
      [
        'control exit, unstarted',
        { answers: { exit: { kind: 'unstarted', reason: 'ssh: not found' } } },
        { opened: true, closed: true, directory: 'removed', says: '' },
      ],
      [
        'control exit, non-zero',
        { answers: { exit: exited(255, '', 'Control socket connect: Connection refused\n') } },
        { opened: true, closed: true, directory: 'removed', says: '' },
      ],
      [
        'check answers alive',
        { checks: ['alive'] },
        { opened: true, closed: true, directory: 'kept', says: 'is still open' },
      ],
      [
        'check answers absent',
        { checks: ['absent'] },
        { opened: true, closed: true, directory: 'removed', says: '' },
      ],
      [
        'check answers unknown',
        { checks: [exited(255, '', 'Permission denied\n')] },
        { opened: true, closed: true, directory: 'kept', says: 'is not known to be closed' },
      ],
      [
        'check answers unstarted',
        { checks: [{ kind: 'unstarted', reason: 'ssh: not found' }] },
        { opened: true, closed: true, directory: 'kept', says: 'is not known to be closed' },
      ],
      [
        'directory removal',
        { faults: ['remove-directory'] },
        { opened: true, closed: true, directory: 'removed', says: 'EBUSY' },
      ],
    ];
    const observed: (readonly [string, PuniBoundaryOutcome])[] = [];
    for (const [boundary, scenario, expected] of boundaries) {
      const run = await openSession(scenario, { node: 'alpha' });
      const message = messageOf(run.ending);
      const made = run.events.includes('mkdir') && !(scenario.faults ?? []).includes('directory');
      const kept = made && !run.events.includes('remove directory');
      const close = `close it with: ${closeCommand(run.directory, ['alpha-alias'])}`;
      observed.push([
        boundary,
        {
          opened: run.events.includes('master'),
          closed: run.events.includes('exit') && run.events.includes('check'),
          directory: made ? (kept ? 'kept' : 'removed') : 'never made',
          says:
            expected.says === ''
              ? 'exitCode' in run.ending && run.ending.exitCode === 0
                ? ''
                : message
              : message.includes(expected.says) && (!kept || message.includes(close))
                ? expected.says
                : message,
        },
      ]);
      // Whatever else failed, the kubeconfig never outlives the session, and the guard is released.
      expect(run.files.size).toBe((scenario.faults ?? []).includes('remove-file') ? 1 : 0);
      expect(run.events.at(-1)).toBe('release');
    }
    expect(observed).toEqual(boundaries.map(([boundary, , expected]) => [boundary, expected]));
  });

  test('k9s: a master still alive or unknown after -O exit keeps its directory and names the close command', async () => {
    const alive = await openSession({ checks: ['alive'] }, { node: 'alpha' });
    expect(alive.events.filter((event) => event === 'check')).toHaveLength(5);
    // Four pauses of 400 ms between the five checks, each check and the exit bounded by 3 s.
    expect(alive.delays.filter((delay) => delay === 400)).toHaveLength(4);
    expect(alive.delays.filter((delay) => delay === 3000)).toHaveLength(6);
    expect(alive.events).not.toContain('remove directory');
    expect(alive.ending).toEqual({
      defective: `the SSH connection to alpha is still open after ssh -O exit, so ${alive.directory} is kept, holding only its control socket; close it with: ${closeCommand(alive.directory, ['alpha-alias'])}`,
    });

    const closing = await openSession({ checks: ['alive', 'alive', 'absent'] }, { node: 'alpha' });
    expect(closing.events.filter((event) => event === 'check')).toHaveLength(3);
    expect(closing.events).toContain('remove directory');
    expect(closing.ending).toEqual({ exitCode: 0 });

    const unknown = await openSession({ checks: [exited(null)] }, { node: 'alpha' });
    expect(unknown.events.filter((event) => event === 'check')).toHaveLength(5);
    expect(messageOf(unknown.ending)).toContain('is not known to be closed');
    expect(unknown.events).not.toContain('remove directory');
  });

  test(
    'k9s: a signal noted during the kubeconfig query aborts it and cleans up',
    async () => {
      const run = await openSession(
        { answers: { read: 'hang' }, signalAt: { step: 'read', signal: 'SIGTERM' } },
        { node: 'alpha' },
      );
      expect(run.ending).toEqual({ exitCode: 143 });
      expect(run.events).toEqual([
        'guard',
        'mkdir',
        'master',
        'sudo',
        'read',
        'signal SIGTERM',
        'aborted read',
        'exit',
        'check',
        'remove directory',
        'release',
      ]);
      expect(run.started).toEqual([]);

      const real = await runSignalledSession({ hang: 'query' });
      expect({ code: real.code, stdout: real.stdout, left: real.left }).toEqual({
        code: 0,
        stdout: JSON.stringify({ kind: 'exited', exitCode: 143 }),
        left: [],
      });
      expect(real.sshCalls.some((call) => call.includes('-O exit'))).toBeTrue();
    },
    processCaseLimit,
  );

  test(
    'k9s: a child that ignores SIGTERM is killed after the grace and cleanup still runs',
    async () => {
      const run = await openSession(
        { child: 'ignores-term', signalAt: { step: 'child', signal: 'SIGINT' } },
        { node: 'alpha' },
      );
      expect(run.ending).toEqual({ exitCode: 130 });
      expect(run.events.slice(run.events.indexOf('start k9s'))).toEqual([
        'start k9s',
        'signal SIGINT',
        'stop 2000',
        'remove kubeconfig',
        'exit',
        'check',
        'remove directory',
        'release',
      ]);

      const real = await runSignalledSession({ hang: 'k9s' });
      expect({ code: real.code, stdout: real.stdout, left: real.left }).toEqual({
        code: 0,
        stdout: JSON.stringify({ kind: 'exited', exitCode: 143 }),
        left: [],
      });
      // The fake k9s ignores SIGTERM, so only the SIGKILL after the two-second grace ends it.
      expect(real.seconds).toBeGreaterThan(1.9);
      expect(real.sshCalls.some((call) => call.includes('-O exit'))).toBeTrue();
    },
    processCaseLimit,
  );

  test('k9s: a control call that hangs is cut off and reads as unknown, keeping the directory', async () => {
    const run = await openSession(
      { answers: { exit: 'hang' }, checks: ['hang'] },
      { node: 'alpha' },
    );

    expect(run.events.filter((event) => event.startsWith('aborted'))).toEqual([
      'aborted exit',
      ...Array<string>(5).fill('aborted check'),
    ]);
    expect(run.events).not.toContain('remove directory');
    expect(messageOf(run.ending)).toContain(
      `is not known to be closed after ssh -O exit, so ${run.directory} is kept`,
    );
  });

  test('k9s: a master that survives keeps only its socket; the kubeconfig is deleted first', async () => {
    const run = await openSession({ checks: ['alive'] }, { node: 'alpha' });

    expect(run.events.indexOf('remove kubeconfig')).toBeLessThan(run.events.indexOf('exit'));
    expect(run.files.has(`${run.directory}/kubeconfig`)).toBeFalse();
    expect(run.events).not.toContain('remove directory');
    expect(messageOf(run.ending)).toContain('holding only its control socket');
  });

  test('k9s: an aborted or failed master start still runs exit and check before the directory goes', async () => {
    const closedAfter = (events: readonly string[]) =>
      events.slice(events.indexOf('master') + 1).filter((event) => !event.startsWith('signal'));

    const aborted = await openSession(
      { answers: { master: 'hang' }, signalAt: { step: 'master', signal: 'SIGHUP' } },
      { node: 'alpha' },
    );
    expect(aborted.ending).toEqual({ exitCode: 129 });
    expect(closedAfter(aborted.events)).toEqual([
      'aborted master',
      'exit',
      'check',
      'remove directory',
      'release',
    ]);

    for (const answer of [
      exited(255, '', 'ssh: Could not resolve hostname alpha-alias\n'),
      { kind: 'unstarted', reason: 'ssh: not found' } as const,
    ]) {
      const failed = await openSession({ answers: { master: answer } }, { node: 'alpha' });
      expect(closedAfter(failed.events)).toEqual(['exit', 'check', 'remove directory', 'release']);
    }

    const taken = await openSession(
      { answers: { master: exited(255, '', 'bind [127.0.0.1]:20000: Address already in use\n') } },
      { node: 'alpha' },
    );
    expect(taken.ending).toEqual({
      refused:
        'the local port 20000 was taken before ssh could listen on it; run again, or name a free one with --port',
    });
    expect(closedAfter(taken.events)).toEqual(['exit', 'check', 'remove directory', 'release']);
  });

  test('k9s: missing ssh is refused naming openssh-client before anything is created', async () => {
    for (const tools of [['k9s'], []]) {
      const run = await openSession({ tools }, { node: 'alpha' });
      expect(run.ending).toEqual({
        refused:
          'ssh is not on PATH: install the OpenSSH client from the system package manager (openssh-client on Debian and Ubuntu)',
      });
      expect(run.events).toEqual(['guard', 'release']);
    }

    const held = await openSession({ heldPorts: [20000, 21000] }, { node: 'alpha', port: 21000 });
    expect(held.ending).toEqual({
      refused: 'the local port 21000 is in use; name another with --port',
    });
    expect(held.events).toEqual(['guard', 'release']);
    const free = await openSession({ heldPorts: [20000] }, { node: 'alpha' });
    expect(free.ran[0]).toEqual(master(free.directory, ['alpha-alias'], 20001));
  });

  test('k9s: a kubeconfig write that fails part way is still removed', async () => {
    const run = await openSession({ faults: ['write'] }, { node: 'alpha' });

    expect(run.events.slice(run.events.indexOf('write kubeconfig'))).toEqual([
      'write kubeconfig',
      'remove kubeconfig',
      'exit',
      'check',
      'remove directory',
      'release',
    ]);
    expect(run.files.size).toBe(0);
    expect(run.started).toEqual([]);
    expect(messageOf(run.ending)).toStartWith(`writing ${run.directory}/kubeconfig failed: ENOSPC`);
  });

  test('k9s: a failing kubeconfig removal is reported and the master is still closed and checked', async () => {
    const run = await openSession({ faults: ['remove-file'] }, { node: 'alpha' });

    expect(run.events.slice(run.events.indexOf('remove kubeconfig'))).toEqual([
      'remove kubeconfig',
      'exit',
      'check',
      'remove directory',
      'release',
    ]);
    expect(run.ending).toEqual({
      defective: `removing the kubeconfig ${run.directory}/kubeconfig, which holds the cluster's credentials, failed: EPERM: operation not permitted, '${run.directory}/kubeconfig'`,
    });
  });

  test('k9s: the close command named for a surviving master is runnable for both a records node and a test VM', async () => {
    const runtimeDirectory = "/run/user/1000/o'b x";
    const directory = `${runtimeDirectory}/puni-1`;
    for (const [input, destination] of [
      [{ node: 'alpha' }, ['alpha-alias']],
      [{ testVm: 't1plat1' }, ['-F', `${testVmsDirectory}/ssh_config`, 't1plat1']],
    ] as const) {
      const run = await openSession({ checks: ['alive'], runtimeDirectory }, input);
      const close = messageOf(run.ending).split('close it with: ')[1] ?? '';

      expect(wordsOf(close)).toEqual(control(directory, destination, 'exit'));
    }
  });

  test('k9s: any sudo refusal in the preflight names passwordless sudo, before the kubeconfig is read', async () => {
    for (const answer of [
      exited(1, '', 'sudo: a password is required\n'),
      exited(1, '', 'sudo: a terminal is required to read the password\n'),
      exited(1, '', 'deploy is not in the sudoers file.\n'),
      exited(127, '', 'sh: 1: sudo: not found\n'),
      exited(null),
    ]) {
      const run = await openSession({ answers: { sudo: answer } }, { node: 'alpha' });

      expect(messageOf(run.ending)).toContain('give the SSH user passwordless sudo on the node');
      expect(run.events).not.toContain('read');
      expect(run.events.slice(run.events.indexOf('sudo') + 1)).toEqual([
        'exit',
        'check',
        'remove directory',
        'release',
      ]);
    }
  });
  test(
    'k9s-session: master startup completes when ssh exits while the proxy still holds stderr',
    async () => {
      const scratch = mkdtempSync(join(tmpdir(), 'puni-k9s-detach-'));
      const holder = join(scratch, 'holder.pid');
      try {
        const run = await runCapturedToFileOnRealAdapters(
          ['sh', '-c', `sleep 60 & echo $! > '${holder}'; echo started >&2; exit 0`],
          join(scratch, 'master.log'),
        );
        expect(run.outcome).toEqual({
          kind: 'exited',
          exitCode: 0,
          stdout: '',
          stderr: 'started\n',
        });
        // The holder sleeps for a minute: a return that waited for it would take that long.
        expect(run.seconds).toBeLessThan(10);
        expect(run.left).toBeFalse();
      } finally {
        stopHolder(holder);
        rmSync(scratch, { recursive: true, force: true });
      }
    },
    processCaseLimit,
  );

  test(
    'k9s-session: a launcher that exits non-zero returns its exit code and its diagnostics',
    async () => {
      const scratch = mkdtempSync(join(tmpdir(), 'puni-k9s-detach-'));
      try {
        const taken = 'bind [127.0.0.1]:20000: Address already in use';
        const run = await runCapturedToFileOnRealAdapters(
          ['sh', '-c', `echo '${taken}' >&2; exit 255`],
          join(scratch, 'master.log'),
        );
        expect(run.outcome).toEqual({
          kind: 'exited',
          exitCode: 255,
          stdout: '',
          stderr: `${taken}\n`,
        });
        expect(run.left).toBeFalse();

        const missing = join(scratch, 'gone', 'master.log');
        const marker = join(scratch, 'ran');
        const unwritable = await runCapturedToFileOnRealAdapters(
          ['sh', '-c', `: > '${marker}'`],
          missing,
        );
        expect(unwritable.outcome.kind === 'exited' && unwritable.outcome.exitCode).not.toBe(0);
        expect(unwritable.outcome.kind === 'exited' && unwritable.outcome.stderr).toContain(
          missing,
        );
        expect(existsSync(marker)).toBeFalse();
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    },
    processCaseLimit,
  );

  test(
    'k9s: k9s starts its sudo query while the SSH jump process still holds stderr',
    async () => {
      const real = await runSignalledSession({ hang: 'query', masterLeavesHolder: true });
      expect({ code: real.code, stdout: real.stdout, left: real.left }).toEqual({
        code: 0,
        stdout: JSON.stringify({ kind: 'exited', exitCode: 143 }),
        left: [],
      });
      expect(real.sshCalls.some((call) => call.includes('sudo'))).toBeTrue();
      expect(real.sshCalls.some((call) => call.includes('-O exit'))).toBeTrue();
    },
    processCaseLimit,
  );
});
